import { useMemo } from 'react';
import { estimateWorkout, historicalSetPace } from '../engine/workoutEstimate';
import type { WorkoutSession } from '../types';

export function WorkoutEstimate({ session, history, now }: {
  session: WorkoutSession;
  history: WorkoutSession[];
  now: number;
}) {
  const pace = useMemo(() => historicalSetPace(session, history), [session, history]);
  const estimate = estimateWorkout(session, pace, now);
  if (!estimate) return null;
  if (estimate.state === 'learning') {
    return (
      <p className="workout-estimate" title="Finish two timed workouts on this program day or custom template to see a finish estimate.">
        {estimate.paused && 'Paused · '}Learning your pace
      </p>
    );
  }
  const minutes = Math.max(1, Math.round(estimate.remainingMs / 60_000));
  const finish = estimate.finishAt === null ? null : new Date(estimate.finishAt);
  return (
    <p className="workout-estimate" title="Based on your recent pace and remaining sets, including optional work.">
      {finish === null && 'Paused · '}~{minutes} min left
      {finish && <> · Finish around <time dateTime={finish.toISOString()}>{finish.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time></>}
    </p>
  );
}
