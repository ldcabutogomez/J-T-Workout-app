import type { RunSession, UserProfile, WorkoutSession } from '../types';
import { applyPosition, planRealignment, positionOf, type Realignment } from '../engine/realignment';
import { todayKey } from '../engine/schedule';
import { profileCycleId } from '../engine/cycles';
import { readLock } from '../lib/lock';
import { sanitizeProfile } from './schema';

export const RECOVERY_STORE = 'scheduleRecovery';
const STALE = 'The profile, workout or calendar changed. Reopen the app and review the latest records.';
const DRAFT = 'Finish the active workout or history edit first. Your draft has been kept.';

export interface RecoveryPreview {
  profileId: string;
  token: string;
  today: string;
  zone: string;
  date: string;
  undo: boolean;
  plan: Realignment;
}

interface RecoveryCopy {
  preview: RecoveryPreview;
  profile: UserProfile;
  sessions: WorkoutSession[];
  runs: RunSession[];
}

const stagedKey = (id: string) => ['preview', id];
const undoKey = (id: string) => ['undo', id];
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// Compare raw structured clones, including absent vs undefined fields and unrounded weights.
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key)
    && same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

function checkOwner(id: string) {
  if (readLock() !== id) throw new Error('Confirm who uses this phone in Settings and reopen the app.');
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Await only requests in this transaction. No user interaction or other task can occur inside it.
function transaction<T>(database: IDBDatabase, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction([RECOVERY_STORE, 'profiles', 'sessions', 'activeSessions', 'runs'], 'readwrite');
    let result: T;
    let failure: unknown;
    tx.oncomplete = () => resolve(result);
    const storageError = new Error('Local storage could not save the schedule. Nothing changed. Check free space and retry.');
    tx.onabort = () => reject(failure ?? storageError);
    work(tx).then(value => { result = value; }, error => {
      failure = error instanceof DOMException ? storageError : error;
      try { tx.abort(); } catch { reject(failure); }
    });
  });
}

async function records(tx: IDBTransaction) {
  const [profiles, sessions, drafts, runs] = await Promise.all([
    read<UserProfile[]>(tx.objectStore('profiles').getAll()),
    read<WorkoutSession[]>(tx.objectStore('sessions').getAll()),
    read<WorkoutSession[]>(tx.objectStore('activeSessions').getAll()),
    read<RunSession[]>(tx.objectStore('runs').getAll()),
  ]);
  return { profiles, sessions, drafts, runs };
}

function selected(rows: Awaited<ReturnType<typeof records>>, id: string) {
  checkOwner(id);
  if (rows.drafts.some(item => item.profileId === id)) throw new Error(DRAFT);
  const profile = rows.profiles.find(item => item.id === id);
  if (!profile || profileCycleId(sanitizeProfile(profile)) !== profileCycleId(profile)) throw new Error(STALE);
  const sessions = rows.sessions.filter(item => item.profileId === id);
  if (sessions.some(item => !['completed', 'partial', 'skipped'].includes(item.status) || !Number.isFinite(item.completedTime ?? item.startTime)
    || (item.status === 'completed' && !item.exercises?.length))) {
    throw new Error('Some saved workouts need review before this schedule can be changed.');
  }
  return { profile, sessions, runs: rows.runs.filter(item => item.profileId === id) };
}

function canUndo(saved: RecoveryCopy | undefined, profile: UserProfile) {
  return saved && saved.profile.id === profile.id && profileCycleId(saved.profile) === profileCycleId(profile)
    && same(saved.preview.plan.position, positionOf(profile));
}

export async function hasUndo(database: IDBDatabase, profile: UserProfile): Promise<boolean> {
  const store = database.transaction(RECOVERY_STORE).objectStore(RECOVERY_STORE);
  const backup = await read<RecoveryCopy | undefined>(store.get(undoKey(profile.id)));
  return Boolean(canUndo(backup, profile));
}

/** Commit and read back a local copy before allowing the confirmation screen to appear. */
export function stageRecovery(database: IDBDatabase, expected: UserProfile, history: WorkoutSession[], date: string, undo: boolean) {
  return transaction(database, async tx => {
    const mine = selected(await records(tx), expected.id);
    const { profile, sessions } = mine;
    const byId = new Map(history.filter(item => !item.isDemo).map(item => [item.sessionId, item]));
    if (!same(sanitizeProfile(profile), sanitizeProfile(expected))
      || sessions.length !== byId.size || sessions.some(item => !same(item, byId.get(item.sessionId)))) throw new Error(STALE);
    const store = tx.objectStore(RECOVERY_STORE);
    const previous = undo ? await read<RecoveryCopy | undefined>(store.get(undoKey(profile.id))) : undefined;
    if (undo && (!canUndo(previous, profile) || !same(previous?.sessions, sessions))) {
      throw new Error('The plan or history changed since realignment. Make a new preview instead.');
    }
    const today = todayKey();
    const plan = planRealignment(profile, sessions, date, today, previous && positionOf(previous.profile));
    if (same(positionOf(profile), plan.position)) throw new Error('Already aligned. No workouts or dates need to change.');
    const preview = { profileId: profile.id, date, today, zone: zone(), undo, plan, token: crypto.randomUUID() };
    const copy: RecoveryCopy = { ...mine, preview };
    await read(store.put(copy, stagedKey(profile.id)));
    if (!same(copy, await read(store.get(stagedKey(profile.id))))) throw new Error('Could not verify the local backup. No changes made.');
    checkOwner(profile.id);
    return preview;
  });
}

export function commitRecovery(database: IDBDatabase, preview: RecoveryPreview) {
  return transaction(database, async tx => {
    const id = preview.profileId;
    const store = tx.objectStore(RECOVERY_STORE);
    const copy = await read<RecoveryCopy | undefined>(store.get(stagedKey(id)));
    if (!copy || !same(copy.preview, preview) || preview.today !== todayKey() || preview.zone !== zone()) throw new Error(STALE);
    const before = await records(tx);
    const mine = selected(before, id);
    if (!same(copy, { ...mine, preview })) throw new Error(STALE);

    const updated = applyPosition(mine.profile, preview.plan.position);
    const expected = { ...before, profiles: before.profiles.map(p => p.id === id ? updated : p) };
    await read(tx.objectStore('profiles').put(updated));
    if (preview.undo) await read(store.delete(undoKey(id)));
    else {
      await read(store.put(copy, undoKey(id)));
      if (!same(copy, await read(store.get(undoKey(id))))) throw new Error('Could not verify Undo. No changes made.');
    }
    await read(store.delete(stagedKey(id)));
    // Read every row under the same lock. Any unexpected change aborts the entire write, including Undo.
    if (!same(expected, await records(tx))) throw new Error('Verification failed. The schedule change was rolled back.');
    checkOwner(id);
    if (preview.today !== todayKey() || preview.zone !== zone()) throw new Error(STALE);
    return sanitizeProfile(updated);
  });
}

export function discardPreview(database: IDBDatabase, preview: RecoveryPreview) {
  return transaction(database, async tx => {
    const store = tx.objectStore(RECOVERY_STORE);
    const key = stagedKey(preview.profileId);
    if ((await read<RecoveryCopy | undefined>(store.get(key)))?.preview.token === preview.token) await read(store.delete(key));
  });
}
