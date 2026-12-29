import { pendingSetKeys, hasVolatileSetEdits } from '../lib/pendingSetEdits';
import { pendingNotesKeys, hasVolatileNotes } from '../lib/pendingNotes';
import { readDeliveries } from '../sync/activityDelivery';
import type { BackupRows } from './backupStore';
import { sameStoredValue } from './sameStoredValue';

const delivery = 'jnt2_activity_delivery_';
const prefixes = ['jnt2_pending_set_v1:', 'jnt2_pending_note_v1:', delivery];
type Entries = [string, string][];

/** Only for device-local recovery. Never a field in a shared backup. */
export function privateEntries(): Entries {
  if (hasVolatileSetEdits() || hasVolatileNotes()) {
    throw new Error('Some input exists only in memory. Finish saving or discard those entries before replacing records.');
  }
  const entries: Entries = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && prefixes.some(prefix => key.startsWith(prefix))) {
      const value = localStorage.getItem(key);
      if (value !== null) entries.push([key, value]);
    }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

export function importWarning(entries: Entries) {
  const inputs = entries.some(([key]) => !key.startsWith(delivery));
  const choices = entries.flatMap(([key]) => key.startsWith(delivery) ? Object.values(readDeliveries(key)) : []);
  if (choices.some(row => row.state === 'removing')) {
    throw new Error('An Activity removal is pending. Finish syncing it before replacing records.');
  }
  const posts = choices.some(row => 'request' in row);
  return [
    inputs && 'Unlogged inputs will be kept privately on this phone for Undo.',
    posts && 'Queued Activity posts will stop. Undo will leave them unconfirmed until you review the feed.',
    (inputs || posts) && 'Cancel to finish those changes first.',
  ].filter(Boolean).join(' ');
}

// Undo only applies to the original, verified draft rows. Rebuild the allowed
// keys from them. Ignore unrelated, future or completed inputs and never turn
// a recovery record into permission to write to another account.
function restorable(rows: BackupRows, entries: Entries): Entries {
  const allowed = new Map<string, number>();
  for (const draft of rows.activeSessions) {
    for (const key of [...pendingSetKeys(draft), ...pendingNotesKeys(draft)]) allowed.set(key, draft.updatedTime);
  }
  const result: Entries = [];
  for (const [key, value] of entries) {
    if (typeof key !== 'string' || typeof value !== 'string') continue;
    try {
      if (key.startsWith(delivery)) {
        const scope = JSON.parse(key.slice(delivery.length));
        if (!Array.isArray(scope) || scope.length !== 3 || !rows.profiles.some(row => row.id === scope[1])) continue;
        const choices = Object.entries(JSON.parse(value)).map(([id, row]) => {
          // Never restore a request, including if the local copy is damaged.
          const state = (row as { state?: string })?.state;
          return [id, { state: state === 'posted' || state === 'private' ? state : 'unconfirmed' }];
        });
        result.push([key, JSON.stringify(Object.fromEntries(choices))]);
      } else if (allowed.has(key)) {
        const edit = JSON.parse(value);
        if (Number.isFinite(edit?.updatedTime) && edit.updatedTime <= allowed.get(key)!) result.push([key, value]);
      }
    } catch { /* Ignore a damaged pending entry. */ }
  }
  return result;
}

/** Bridge device-only localStorage inputs and the database transaction. A
 * failed read-back or an IndexedDB abort must leave the old inputs in place. */
export function switchPrivateEntries(before: Entries, target: BackupRows, recovered: Entries = []) {
  if (!sameStoredValue(before, privateEntries())) throw new Error('Pending input changed during import. Please try again.');
  const next = new Map(restorable(target, recovered));
  const previous = new Map(before);
  const applied: string[] = [];
  const write = (key: string, raw?: string) => {
    if (raw === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  };
  const rollback = () => {
    for (const key of applied.reverse()) {
      if (localStorage.getItem(key) === (next.get(key) ?? null)) write(key, previous.get(key));
    }
  };
  try {
    for (const key of new Set([...previous.keys(), ...next.keys()])) {
      write(key, next.get(key));
      applied.push(key);
      if (localStorage.getItem(key) !== (next.get(key) ?? null)) throw new Error('Could not verify local input recovery.');
    }
  } catch (error) {
    rollback();
    throw error;
  }
  return rollback;
}
