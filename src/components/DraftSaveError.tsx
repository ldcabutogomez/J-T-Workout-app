import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { DraftFailure } from '../lib/useWorkoutDraft';
import type { WorkoutSession } from '../types';

function pendingChanges(current: WorkoutSession | null, pending: WorkoutSession | null) {
  if (!pending) return [];
  const changes: string[] = [];
  if (pending.note !== current?.note) changes.push(`Workout note · ${pending.note || 'removed'}`);
  for (const exercise of pending.exercises) {
    const old = current?.exercises.find(item => item.slotId === exercise.slotId);
    if (exercise.userNote !== old?.userNote) changes.push(`${exercise.exerciseName} · ${exercise.userNote || 'note removed'}`);
    exercise.sets.forEach((set, index) => {
      const before = old?.sets.find(item => item.setId === set.setId);
      if (!before?.completed && !set.completed) return;
      if (before?.completed === set.completed && before.actualReps === set.actualReps && before.load === set.load && before.rir === set.rir) return;
      const effort = set.completed ? `${set.actualReps} reps @ ${set.load} ${set.unit} · RIR ${set.rir ?? '—'}` : 'Undo';
      changes.push(`${exercise.exerciseName} · Set ${index + 1} · ${effort}`);
    });
  }
  return changes;
}

/** A failed write stays visible even if the lifter navigated away while the transaction was pending. */
export function DraftSaveError({ failure, current, onReload }: {
  failure: DraftFailure;
  current: WorkoutSession | null;
  onReload: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const changes = pendingChanges(current, failure.pending);
  return createPortal(
    <dialog ref={ref} role="alertdialog" aria-labelledby="draft-error" aria-describedby="draft-help"
      onCancel={event => event.preventDefault()}
      className="m-auto w-[calc(100%-1.5rem)] max-w-md max-h-[90dvh] overflow-y-auto rounded-3xl bg-surface p-5 text-ink shadow-xl backdrop:bg-ink/60">
      <h2 id="draft-error" className="text-xl font-black text-bad">{failure.conflict ? 'Workout changed in another tab' : 'Workout not saved'}</h2>
      <p id="draft-help" className="mt-2 text-sm">{failure.conflict
        ? 'This view is out of date. The newer records on this device are protected. Check the saved workout before entering your changes again.'
        : failure.message}</p>
      {changes.length > 0 && <section className="mt-3 rounded-xl bg-sunk p-3 text-sm">
        <h3 className="font-bold">Unsaved in this tab</h3>
        <ul className="space-y-1 break-words">{changes.map((text, index) => <li key={index}>{text}</li>)}</ul>
      </section>}
      {!failure.conflict && <>
        <p className="mt-3 text-sm">Keep this window open. Retry to save your changes.</p>
        <button type="button" onClick={failure.retry} className="btn-primary mt-3 w-full">Retry save</button>
      </>}
      <p className="mt-4 text-sm text-muted">Reloading discards unsaved changes in this tab. Write them down first.</p>
      <button type="button" onClick={onReload} className="btn-secondary mt-2 w-full">Reload saved workout</button>
    </dialog>, document.body,
  );
}
