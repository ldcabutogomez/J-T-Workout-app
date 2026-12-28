import { Link2 } from 'lucide-react';
import type { LoggedExercise, WorkoutSession } from '../types';
import { pairedWith } from '../engine/supersets';

export function SupersetPicker({ session, exercise, onPair, busy }: {
  session: WorkoutSession;
  exercise: LoggedExercise;
  onPair: (slot: string, partner?: string) => void;
  busy: boolean;
}) {
  if (session.isEditingCompleted || !exercise.sets.length) return null;
  const id = pairedWith(session, exercise.slotId);
  const options = session.exercises.filter(other => other.slotId !== exercise.slotId && (other.slotId === id ||
    (!pairedWith(session, other.slotId) && other.sets.some(set => !set.completed))));
  if (!options.length || (!id && exercise.sets.every(set => set.completed))) return null;
  return (
    <label className="superset-picker">
      <Link2 size={16} aria-hidden /> Superset
      <select aria-label={'Pair ' + exercise.exerciseName + ' with'} value={id ?? ''} disabled={busy}
        onChange={event => onPair(exercise.slotId, event.target.value || undefined)}>
        <option value="">{id ? 'Unpair exercises' : 'Choose exercise'}</option>
        {options.map(other => <option key={other.slotId} value={other.slotId}>{session.exercises.indexOf(other) + 1} · {other.exerciseName}</option>)}
      </select>
    </label>
  );
}
