import { cleanNote, setExerciseNote, setSessionNote } from '../engine/sessionEngine';
import type { LoggedExercise, WorkoutSession } from '../types';

const prefix = 'jnt2_pending_note_v1:';
type Edit = { updatedTime: number; text: string; base: string; submitted?: string[] };
const temporary = new Map<string, Edit | null>();
const listeners = new Set<() => void>();
export function subscribeNotes(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function scope(s: WorkoutSession) {
  return prefix + JSON.stringify([s.profileId, s.sessionId, s.startTime, !!s.isEditingCompleted]) + ':';
}

export function pendingNoteKey(s: WorkoutSession, exercise?: LoggedExercise) {
  return scope(s) + (exercise ? JSON.stringify([exercise.slotId, exercise.exerciseId]) : 'session');
}

function stored(key: string): Edit | undefined {
  try {
    const row = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Number.isFinite(row?.updatedTime) && typeof row.base === 'string' && typeof row.text === 'string'
        && (row.submitted === undefined || (Array.isArray(row.submitted) && row.submitted.every((text: unknown) => typeof text === 'string')))
        && row.text === cleanNote(row.text)) return row;
  } catch { /* Ignore inaccessible or invalid rows. */ }
}

function read(key: string) {
  return temporary.has(key) ? temporary.get(key) ?? undefined : stored(key);
}

function store(key: string, edit: Edit | null, reset = false) {
  try {
    // A stale tab retains its own text in memory without replacing a newer edit.
    const local = edit ?? temporary.get(key);
    if (!reset && local && (stored(key)?.updatedTime ?? 0) > local.updatedTime) {
      if (edit) throw new Error('Newer local note');
    } else {
      const raw = edit ? JSON.stringify(edit) : null;
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
      if (localStorage.getItem(key) !== raw) throw new Error('Note recovery unavailable');
    }
    temporary.delete(key);
  } catch { temporary.set(key, edit); }
  listeners.forEach(listener => listener());
  return !temporary.has(key);
}

export function noteAtRisk(key: string) { return !!temporary.get(key); }

function currentEdit(s: WorkoutSession, exercise?: LoggedExercise) {
  const row = read(pendingNoteKey(s, exercise));
  const base = (exercise ? exercise.userNote : s.note) ?? '';
  // Only recover a draft that still refers to this note or to its queued predecessor.
  if (s.status === 'active' && row && row.updatedTime <= s.updatedTime
      && (base === row.base || row.submitted?.includes(base))) return row;
}

export function pendingNoteText(s: WorkoutSession, exercise?: LoggedExercise) {
  return currentEdit(s, exercise)?.text;
}

export function stageNote(s: WorkoutSession, exercise: LoggedExercise | undefined, text: string) {
  const key = pendingNoteKey(s, exercise);
  const prior = read(key);
  if (s.status !== 'active') return false;
  const base = (exercise ? exercise.userNote : s.note) ?? '';
  return store(key, { updatedTime: s.updatedTime, text: cleanNote(text), base, submitted: prior && prior.updatedTime <= s.updatedTime ? prior.submitted : undefined });
}

function* edits(s: WorkoutSession) {
  for (const exercise of [undefined, ...s.exercises]) {
    const edit = currentEdit(s, exercise);
    if (edit) yield { exercise, key: pendingNoteKey(s, exercise), edit };
  }
}

export function pendingNotesKeys(s: WorkoutSession) {
  return s.status === 'active' ? [undefined, ...s.exercises].map(exercise => pendingNoteKey(s, exercise)) : [];
}
export function hasVolatileNotes() { return [...temporary.values()].some(Boolean); }
export function hasPendingNotes(s: WorkoutSession) { return !edits(s).next().done; }

// Build on the latest queued workout, including unrelated edits still being saved.
export function applyPendingNotes(s: WorkoutSession) {
  let result = s;
  for (const { exercise, key, edit } of edits(s)) {
    const text = edit.text.trim() ? edit.text : '';
    if (text === ((exercise ? exercise.userNote : s.note) ?? '')) continue;
    // A second blur can arrive before the first write is published.
    store(key, { ...edit, submitted: [...new Set([...(edit.submitted ?? []), text])] });
    result = exercise ? setExerciseNote(result, exercise.slotId, text) : setSessionNote(result, text);
  }
  return result;
}

function keys(prefix: string) {
  const keys = new Set(temporary.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch { /* Clear memory even if storage is blocked. */ }
  return [...keys].filter(key => key.startsWith(prefix));
}

export function hasAnyPendingNotes() { return keys(prefix).some(key => !!read(key)); }
export function clearAllPendingNotes() {
  let ok = true;
  for (const key of keys(prefix)) if (!store(key, null, true)) ok = false;
  return ok;
}

// Only call after a successful transaction. Never clear newer input on an older save.
export function reconcilePendingNotes(s: WorkoutSession, discard = false) {
  const keep = new Set<string>();
  if (!discard) {
    for (const { key, exercise, edit } of edits(s)) {
      const saved = (exercise ? exercise.userNote : s.note) ?? '';
      if ((edit.text.trim() ? edit.text : '') !== saved) keep.add(key);
    }
  }
  for (const key of keys(scope(s))) {
    if (!keep.has(key) && (read(key)?.updatedTime ?? 0) <= s.updatedTime) store(key, null);
  }
}
