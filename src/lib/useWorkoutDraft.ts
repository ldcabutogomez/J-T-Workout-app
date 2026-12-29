import { useEffect, useRef, useState } from 'react';
import { isWorkoutPaused } from './workoutTimer';
import { reconcilePendingNotes } from './pendingNotes';
import { reconcilePendingSetEdits } from './pendingSetEdits';
import { dbService, DraftConflictError } from '../storage/db';
import type { WorkoutSession, UserProfile } from '../types';

type Draft = WorkoutSession | null;

export interface DraftFailure {
  conflict: boolean;
  message: string;
  retry: () => void;
  pending: Draft;
}

/**
 * Derive rapid edits from the latest input. Only committed rows reach the UI or a partner snapshot.
 * Keep an interrupted edit at the front until a deliberate retry or reload. A later edit depends
 * on that exact predecessor, so it must never jump the queue even if the storage error was transient.
 */
export function useWorkoutDraft() {
  const [activeSession, setActive] = useState<Draft>(null);
  const committed = useRef<Draft>(null);
  const latest = useRef<Draft>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<DraftFailure | null>(null);
  const tail = useRef(Promise.resolve());
  const busy = useRef(false);
  const exclusive = useRef(false);
  const leaving = useRef(false);

  useEffect(() => {
    if (!saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!busy.current || leaving.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saving]);

  function publish(value: Draft) {
    if (value) {
      reconcilePendingSetEdits(value, committed.current);
      reconcilePendingNotes(value);
    }
    committed.current = value;
    setActive(value);
  }

  // Only when loading this owner or inside an exclusive operation with no queued edits.
  function adopt(value: Draft) {
    latest.current = value;
    publish(value);
  }

  function markSaving(value: boolean) {
    busy.current = value;
    setSaving(value);
  }

  // Retry only the atomic storage call. Never replay a celebration, notification or profile change.
  async function write<T>(operation: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        const conflict = error instanceof DraftConflictError;
        const message = error instanceof Error && error.name === 'QuotaExceededError'
          ? 'Storage is full. Free space on this device without clearing app data.'
          : error instanceof Error ? error.message : 'The device could not store this change.';
        await new Promise<void>(resume => {
          setFailure({ conflict, message, pending: latest.current, retry: () => {
            if (conflict) return;
            setFailure(null);
            resume();
          } });
        });
      }
    }
  }

  function save(session: WorkoutSession, profile?: UserProfile) {
    if (exclusive.current) throw new Error('Wait for the current workout change to finish.');
    const previous = latest.current;
    if (isWorkoutPaused(previous) && isWorkoutPaused(session)) throw new Error('Resume the workout before making changes.');
    latest.current = session;
    markSaving(true);
    const operation = tail.current.then(async () => {
      await write(() => dbService.saveActiveSession(session, previous, profile));
      publish(session);
      if (tail.current === operation && !exclusive.current) markSaving(false);
    });
    tail.current = operation;
    return operation;
  }

  // Close the queue before awaiting it. A note blur followed immediately by Finish must be included,
  // and no late tap may resurrect a workout while completion or discard is in flight.
  async function transition<T>(operation: () => Promise<T>): Promise<T> {
    if (exclusive.current) throw new Error('Wait for the current workout change to finish.');
    exclusive.current = true;
    markSaving(true);
    try {
      await tail.current;
      return await operation();
    } finally {
      exclusive.current = false;
      markSaving(false);
    }
  }

  function reload() {
    leaving.current = true;
    window.location.reload();
  }

  return { activeSession, committed, latest, busy, saving, failure, adopt, save, write, transition, reload };
}
