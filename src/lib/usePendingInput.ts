import { useState, useSyncExternalStore } from 'react';
import type { WorkoutSession } from '../types';
import {
  hasPendingSetEdits, pendingEditAtRisk, readPendingSetEdit, writePendingSetEdit, type PendingSetEdit,
} from './pendingSetEdits';
import { setInputProblem } from './setInput';

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Used by the save indicator, independently of the committed workout snapshot. */
export function useUnloggedInput(session: WorkoutSession | null) {
  return useSyncExternalStore(subscribe, () => !!session && hasPendingSetEdits(session));
}

/** Mount the owning input with a React key that includes the edit key. */
export function usePendingInput(key: string, session: WorkoutSession) {
  const [edit, setEdit] = useState<PendingSetEdit>(() => readPendingSetEdit(key) ?? {});
  const [atRisk, setAtRisk] = useState(() => pendingEditAtRisk(key));

  function update(next: PendingSetEdit) {
    setEdit(next);
    // Keep an invalid number visible while correcting it. Persist a blank
    // in its place so a stale previously valid number cannot be resurrected.
    const safe = { ...next };
    if (setInputProblem(safe.load ?? '', '')) safe.load = '';
    if (setInputProblem('', safe.reps ?? '')) safe.reps = '';
    const changed = Object.values(safe).some(value => value !== undefined);
    setAtRisk(!writePendingSetEdit(key, changed ? safe : null, session));
    listeners.forEach(listener => listener());
  }

  return { edit, atRisk, update };
}
