import type { BackupExportData } from '../types';
import { sameStoredValue } from './sameStoredValue';
import { switchPrivateEntries } from './privateInputs';
import { RECOVERY_STORE } from './realignment';

const collections = ['profiles', 'sessions', 'activeSessions', 'runs'] as const;
type Collection = typeof collections[number];
export type BackupRows = Pick<BackupExportData, Collection>;
export type BackupMode = 'export' | 'repair' | 'reject-duplicates' | 'replace-all' | 'undo';
const undoKey = 'pre_import_snapshot';
type ScheduleCopy = [IDBValidKey, unknown];
type Entries = [string, string][];
type ImportCopy = { inputs?: Entries; backup: BackupExportData; schedules: ScheduleCopy[] };

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function entryKey(name: Collection, item: BackupRows[Collection][number]) {
  if (name === 'profiles' && 'id' in item) return item.id;
  if (name === 'runs' && 'runId' in item) return item.runId;
  if (name === 'activeSessions' && 'profileId' in item) return item.profileId;
  if (name === 'sessions' && 'sessionId' in item) return item.sessionId;
  throw new Error('Missing backup record ID.');
}

function verify(expected: BackupRows, actual: BackupRows) {
  for (const name of collections) {
    const byId = new Map(expected[name].map(row => [entryKey(name, row), row]));
    if (byId.size !== expected[name].length || actual[name].length !== byId.size ||
      actual[name].some(row => !sameStoredValue(byId.get(entryKey(name, row)), row))) {
      throw new Error('Verification failed. Local data was not replaced.');
    }
  }
}

async function rowsIn(tx: IDBTransaction): Promise<BackupRows> {
  const [profiles, sessions, activeSessions, runs] = await Promise.all(
    collections.map(name => read(tx.objectStore(name).getAll())),
  );
  return { profiles, sessions, activeSessions, runs };
}

function merged(before: BackupRows, data: BackupRows): BackupRows {
  return {
    profiles: [...before.profiles, ...data.profiles],
    sessions: [...before.sessions, ...data.sessions],
    activeSessions: [...before.activeSessions, ...data.activeSessions],
    runs: [...before.runs, ...data.runs],
  };
}

type Plan<T> = { inputs?: Entries; result: T; write?: BackupRows; preserve?: BackupExportData };
type Prepare<T> = (before: BackupRows, undo?: unknown) => Plan<T>;

// Older builds kept a plain JSON file in localStorage, even on devices using IndexedDB.
function legacyCopy(prefix: string): unknown {
  const raw = localStorage.getItem(prefix + '_' + undoKey);
  return raw ? JSON.parse(raw) : undefined;
}

export async function hasImportCopy(db: IDBDatabase | null, prefix: string): Promise<boolean> {
  if (db) {
    const found = await read(db.transaction(RECOVERY_STORE).objectStore(RECOVERY_STORE).getKey(undoKey));
    if (found !== undefined) return true;
  }
  try { return Boolean(localStorage.getItem(prefix + '_' + undoKey)); } catch { return false; }
}

async function processIndexedDB<T>(tx: IDBTransaction, prefix: string, mode: BackupMode, prepare: Prepare<T>, onRollback: (undo: () => void) => void): Promise<T> {
  const before = await rowsIn(tx);
  const replace = mode === 'replace-all' || mode === 'undo';
  const recovery = replace ? tx.objectStore(RECOVERY_STORE) : undefined;
  const copy: ImportCopy | undefined = mode === 'undo' ? await read(recovery!.get(undoKey)) : undefined;
  const legacy = mode === 'undo' && !copy ? legacyCopy(prefix) as (BackupExportData & { inputs?: Entries }) | undefined : undefined;
  const plan = prepare(before, copy?.backup ?? legacy);
  if (!plan.write) return plan.result;

  if (recovery) {
    // Old schedule previews are invalid after replacement. Preserve only actual Undo copies
    // and return them to the original owners if the entire import is undone.
    const schedules: ScheduleCopy[] = [];
    if (plan.preserve) {
      const keys = await read(recovery.getAllKeys());
      for (const key of keys) {
        if (Array.isArray(key) && key[0] === 'undo') schedules.push([key, await read(recovery.get(key))]);
      }
    }
    recovery.clear();
    if (plan.preserve) {
      const snapshot: ImportCopy = { backup: plan.preserve, schedules, inputs: plan.inputs };
      recovery.put(snapshot, undoKey);
      if (!sameStoredValue(await read(recovery.get(undoKey)), snapshot)) {
        throw new Error('The pre-import copy could not be verified. No data was replaced.');
      }
    }
    if (copy) {
      for (const [key, value] of copy.schedules) {
        if (!Array.isArray(key) || key[0] !== 'undo') throw new Error('The saved schedule copy is invalid.');
        recovery.put(value, key);
        if (!sameStoredValue(await read(recovery.get(key)), value)) {
          throw new Error('The previous schedule could not be verified. Undo was cancelled.');
        }
      }
    }
    if (await read(recovery.count()) !== (plan.preserve ? 1 : copy?.schedules.length ?? 0)) {
      throw new Error('Could not verify local undo records. No data was replaced.');
    }
  }

  // Validation migrates older profiles. For a device-local undo the original structured
  // clones must match the saved realignment proof, including absent schema fields.
  const write = copy ? copy.backup : plan.write;
  for (const name of collections) {
    if (mode === 'repair' && name !== 'profiles') continue;
    const store = tx.objectStore(name);
    if (replace) store.clear();
    for (const row of write[name]) {
      if (replace || mode === 'repair') store.put(row); else store.add(row);
    }
  }
  verify(replace || mode === 'repair' ? write : merged(before, write), await rowsIn(tx));
  if (plan.inputs) onRollback(switchPrivateEntries(plan.inputs, write, copy?.inputs ?? legacy?.inputs));
  return plan.result;
}

/** The caller holds the cross-tab Web Lock for the whole operation. Restore successful writes
 * in reverse order on failure, including any earlier pre-import copy. */
function processFallback<T>(prefix: string, mode: BackupMode, prepare: Prepare<T>): T {
  const key = (name: string) => prefix + '_' + name;
  const rows = () => Object.fromEntries(collections.map(name => {
    const values = JSON.parse(localStorage.getItem(key(name)) ?? '[]');
    if (!Array.isArray(values)) throw new Error('Local workout data is unreadable.');
    return [name, values];
  })) as BackupRows;
  const before = rows();
  const legacy = mode === 'undo' ? legacyCopy(prefix) as (BackupExportData & { inputs?: Entries }) | undefined : undefined;
  const plan = prepare(before, legacy);
  if (!plan.write) return plan.result;
  const next = mode === 'reject-duplicates' ? merged(before, plan.write) : plan.write;
  const prior = new Map<string, string | null>();
  const write = (name: string, value: string | null) => {
    const k = key(name);
    const old = localStorage.getItem(k);
    if (value === null) localStorage.removeItem(k); else localStorage.setItem(k, value);
    prior.set(k, old);
    if (localStorage.getItem(k) !== value) throw new Error('Could not verify the local save.');
  };
  try {
    if (plan.preserve) write(undoKey, JSON.stringify({ ...plan.preserve, inputs: plan.inputs }));
    for (const name of collections) {
      if (mode !== 'repair' || name === 'profiles') write(name, JSON.stringify(next[name]));
    }
    verify(next, rows());
    if (mode === 'undo') write(undoKey, null);
    if (plan.inputs) switchPrivateEntries(plan.inputs, next, legacy?.inputs);
  } catch (error) {
    for (const [k, value] of [...prior].reverse()) {
      if (value === null) localStorage.removeItem(k); else localStorage.setItem(k, value);
    }
    throw error;
  }
  return plan.result;
}

/** Snapshot, collision check, recovery copy, writes and read-back share one transaction. */
export function withBackupStore<T>(db: IDBDatabase | null, prefix: string, mode: BackupMode, prepare: Prepare<T>): Promise<T> {
  if (!db) return Promise.resolve(processFallback(prefix, mode, prepare));
  return new Promise<T>((resolve, reject) => {
    const replace = mode === 'replace-all' || mode === 'undo';
    const stores = replace ? [...collections, RECOVERY_STORE] : [...collections];
    const tx = db.transaction(stores, mode === 'export' ? 'readonly' : 'readwrite');
    let result: T;
    let failure: unknown;
    let wrote = false;
    tx.oncomplete = () => {
      if (replace && wrote) {
        try { localStorage.removeItem(prefix + '_' + undoKey); } catch { /* older local copy unavailable */ }
      }
      resolve(result);
    };
    let rollback: (() => void) | undefined;
    tx.onabort = () => {
      try { rollback?.(); } catch (error) { reject(error); return; }
      reject(failure ?? tx.error ?? new Error('Storage transaction aborted. No data was replaced.'));
    };
    processIndexedDB(tx, prefix, mode, (before, undo) => {
      const plan = prepare(before, undo);
      wrote = Boolean(plan.write);
      return plan;
    }, undo => { rollback = undo; }).then(value => { result = value; }, error => {
      failure = error;
      try { tx.abort(); } catch { reject(error); }
    });
  });
}
