import { CornerDownRight } from 'lucide-react';
import type { WorkoutSession } from '../types';
import { pendingSetKey, readPendingSetEdit } from '../lib/pendingSetEdits';
import type { WorkoutStep } from '../engine/workoutFlow';

export function FocusPreview({ step, session }: { step?: WorkoutStep; session: WorkoutSession }) {
  if (!step) return <p className="focus-next">Last set · Review before finishing</p>;
  const { exercise, set, decision } = step;
  const edit = readPendingSetEdit(pendingSetKey(session, exercise, set));
  const weight = edit?.load ?? set.load;
  const target = decision ? 'Choose back-off load' : set.customMode === 'failure' ? 'To failure'
    : set.type === 'mrs' ? 'MRS' : exercise.isExtra && !set.customMode ? 'Your set'
    : `${set.prescribedReps}${set.isAmrap ? '+' : ''} reps`;
  return (
    <div className="focus-next">
      <CornerDownRight aria-hidden size={17} />
      <span><strong>Next · {exercise.exerciseName}</strong>
        <span>Set {exercise.sets.indexOf(set) + 1} · {set.customMode === 'drop' && `Drop stage ${(set.dropStage ?? 0) + 1} · `}
          {!decision && weight !== '' && weight != null && `${weight} ${set.unit} · `}{target}
          {edit && ' · Pending edit'}</span>
      </span>
    </div>
  );
}
