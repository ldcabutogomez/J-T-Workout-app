import type { LoggedExercise, LoggedSet, WorkoutSession } from '../types';
import { setInputProblem } from './setInput';

// Device-local input only. These values must never become part of the session,
// its backup, the leaderboard or a partner snapshot until Log set commits.
export interface PendingSetEdit {
  load?: number | '';
  reps?: number | '';
  rir?: number;
}

const PREFIX = 'jnt2_pending_set_v1:';
type StoredEdit = { updatedTime: number; edit: PendingSetEdit };

function scope(session: WorkoutSession, slotId?: string): string {
  const owner = [session.profileId, session.sessionId, session.startTime, !!session.isEditingCompleted];
  return PREFIX + JSON.stringify(owner) + ':' + (slotId === undefined ? '' : JSON.stringify(slotId) + ':');
}

/** Stable through reordering, notes and automatic load recalculation. An explicit
 * accessory target or back-off decision supersedes a prior pending value. */
export function pendingSetKey(session: WorkoutSession, exercise: LoggedExercise, set: LoggedSet): string {
  if (session.status !== 'active' || set.completed) return '';
  return scope(session, exercise.slotId) + JSON.stringify([
    exercise.exerciseId, exercise.loadNotation, set.setId, set.unit, set.type,
    set.prescribedReps, set.customMode, set.dropGroupId, set.dropStage,
    exercise.isExtra ? set.load : null,
    set.type === 'backoff' ? exercise.manualBackoffLoad : null,
  ]);
}

/** A draft decision is separate from all of the sets its load will affect. */
export function pendingDecisionKey(session: WorkoutSession, exercise: LoggedExercise): string {
  if (session.status !== 'active' || !exercise.manualLoadDecisionPending) return '';
  return scope(session, exercise.slotId) + JSON.stringify([
    exercise.exerciseId, exercise.loadNotation, session.settingsSnapshot.unit,
    exercise.achievedRMWeight, exercise.achievedRMReps,
  ]) + ':decision';
}

function validEdit(key: string, value: unknown): value is PendingSetEdit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { load, reps, rir } = value as PendingSetEdit;
  const allowed = key.endsWith(':decision') ? ['load'] : ['load', 'reps', 'rir'];
  return Object.keys(value).every(field => allowed.includes(field))
    && (load !== undefined || reps !== undefined || rir !== undefined)
    && (load === undefined || load === '' || typeof load === 'number')
    && (reps === undefined || reps === '' || typeof reps === 'number')
    && !setInputProblem(load ?? '', reps ?? '')
    && (rir === undefined || (Number.isInteger(rir) && rir >= 0 && rir <= 3));
}

function decode(key: string, raw: string | null): StoredEdit | null {
  if (!raw) return null;
  try {
    const row = JSON.parse(raw);
    return Number.isFinite(row?.updatedTime) && validEdit(key, row.edit) ? row : null;
  } catch { return null; }
}

// Quota and privacy settings can block storage. Keep this tab's input through
// remounts in that case, with a visible warning until the next confirmed write.
// A null edit masks a stale stored value when even removal fails.
const volatile = new Map<string, { updatedTime: number; edit: PendingSetEdit | null }>();

export function pendingEditAtRisk(key: string): boolean {
  return volatile.has(key);
}

export function readPendingSetEdit(key: string): PendingSetEdit | null {
  if (!key.startsWith(PREFIX)) return null;
  const temporary = volatile.get(key);
  if (temporary) return temporary.edit ? { ...temporary.edit } : null;
  try { return decode(key, localStorage.getItem(key))?.edit ?? null; }
  catch { return null; }
}

function* pendingKeys(session: WorkoutSession) {
  if (session.status !== 'active') return;
  for (const exercise of session.exercises) {
    if (exercise.manualLoadDecisionPending) yield pendingDecisionKey(session, exercise);
    for (const set of exercise.sets) {
      if (!set.completed) yield pendingSetKey(session, exercise, set);
    }
  }
}

export function pendingSetKeys(session: WorkoutSession): string[] {
  return [...pendingKeys(session)];
}

export function hasVolatileSetEdits() {
  return volatile.size > 0;
}

export function hasPendingSetEdits(session: WorkoutSession): boolean {
  for (const key of pendingKeys(session)) if (readPendingSetEdit(key)) return true;
  return false;
}

function persist(key: string, edit: PendingSetEdit | null, session?: WorkoutSession, expected?: string | null): boolean {
  const temporary = volatile.get(key);
  const updatedTime = session?.updatedTime ?? temporary?.updatedTime ?? 0;
  if (temporary && temporary.updatedTime > updatedTime) return false;
  try {
    const previous = localStorage.getItem(key);
    if (expected !== undefined && previous !== expected) return false;
    if (session && (decode(key, previous)?.updatedTime ?? 0) > updatedTime) return false;
    const next = edit === null ? null : JSON.stringify({ updatedTime, edit });
    if (next === null) localStorage.removeItem(key);
    else localStorage.setItem(key, next);
    if (localStorage.getItem(key) === next) {
      volatile.delete(key);
      return true;
    }
  } catch { /* Memory only until a later successful input or clear. */ }
  volatile.set(key, { updatedTime, edit: edit && { ...edit } });
  return false;
}

/** Write on input, including an explicit blank. A failed write is never a successful save. */
export function writePendingSetEdit(key: string, edit: PendingSetEdit | null, session?: WorkoutSession): boolean {
  if (!key.startsWith(PREFIX) || (edit !== null && !validEdit(key, edit))) return false;
  if (session && !session.exercises.some(exercise =>
    key.startsWith(scope(session, exercise.slotId)) &&
    (pendingDecisionKey(session, exercise) === key || exercise.sets.some(set => pendingSetKey(session, exercise, set) === key))
  )) return false;
  return persist(key, edit, session);
}

// Snapshot matching keys before deleting. A stale tab should leave a newer
// draft's changes alone, even if the exercise was swapped in the meantime.
function clean(prefix: string, session?: WorkoutSession, keep?: Set<string>, loadsOnly = false, moved?: Map<string, string>): boolean {
  const keys = new Set(volatile.keys());
  let ok = true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch { ok = false; }
  for (const key of keys) {
    if (!key.startsWith(prefix) || keep?.has(key)) continue;
    let raw: string | null | undefined;
    try { raw = localStorage.getItem(key); } catch { ok = false; }
    const row = volatile.get(key) ?? decode(key, raw ?? null);
    if (session && row && row.updatedTime > session.updatedTime) continue;
    let next: PendingSetEdit | null = null;
    const destination = moved?.get(key);
    if ((loadsOnly || destination) && row?.edit) {
      const { load, ...effort } = row.edit;
      if (loadsOnly && load === undefined) continue;
      if (effort.reps !== undefined || effort.rir !== undefined) {
        if (!destination) next = effort;
        // A different tab may already have typed on the updated row.
        else if (!readPendingSetEdit(destination)
          && !persist(destination, effort, session, null)) ok = false;
      }
    }
    if (!persist(key, next, session, raw)) ok = false;
  }
  return ok;
}

/** Use the committed session, never the optimistic write queue. */
export function reconcilePendingSetEdits(session: WorkoutSession, previous?: WorkoutSession | null): boolean {
  // Choosing a back-off load changes the row key. Carry over only reps and
  // RIR when that choice was the sole difference in the input's identity.
  const moved = new Map<string, string>();
  if (previous && scope(previous) === scope(session) && session.status === 'active') {
    for (const exercise of session.exercises) {
      const prior = previous.exercises.find(item => item.slotId === exercise.slotId);
      if (!prior || prior.manualBackoffLoad === exercise.manualBackoffLoad) continue;
      const before = { ...exercise, manualBackoffLoad: prior.manualBackoffLoad };
      for (const set of exercise.sets) {
        if (set.completed || set.type !== 'backoff') continue;
        const old = prior.sets.find(item => item.setId === set.setId);
        const from = pendingSetKey(session, before, set);
        if (old && pendingSetKey(previous, prior, old) === from) {
          moved.set(from, pendingSetKey(session, exercise, set));
        }
      }
    }
  }
  return clean(scope(session), session, new Set(pendingKeys(session)), false, moved);
}

export function clearPendingSetEdits(session: WorkoutSession, slotId?: string): boolean {
  return clean(scope(session, slotId), session);
}

/** A machine reset clears only weights. Reps and RIR remain the lifter's own input. */
export function clearPendingLoads(session: WorkoutSession, slotId: string): boolean {
  return clean(scope(session, slotId), session, undefined, true);
}

/** Only after a successful database reset or replace-all operation. */
export function clearAllPendingSetEdits(): boolean {
  return clean(PREFIX);
}
