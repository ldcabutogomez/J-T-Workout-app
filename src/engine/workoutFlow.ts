import { partnerStep } from './supersets';
import type { LoggedExercise, LoggedSet, WorkoutSession } from '../types';
import { requiredExercises } from './extras';

export interface WorkoutStep {
  exercise: LoggedExercise;
  set: LoggedSet;
  decision: boolean;
}

/** Navigation is a projection of committed work. It never rearranges or completes sets. */
export function workoutFlow(session: WorkoutSession, preferredSlotId?: string) {
  const required = new Set(requiredExercises(session));
  const remaining = session.exercises.filter(exercise => exercise.sets.some(set => !set.completed));
  const preferred = remaining.find(exercise => exercise.slotId === (preferredSlotId ?? session.supersetNext));
  const order = [
    ...(preferred ? [preferred] : []),
    ...remaining.filter(exercise => exercise !== preferred && required.has(exercise)),
    ...remaining.filter(exercise => exercise !== preferred && !required.has(exercise)),
  ];
  const steps: WorkoutStep[] = [];
  for (const exercise of order) {
    for (const set of exercise.sets) {
      if (set.completed) continue;
      const decision = set.type === 'backoff' && !!exercise.manualLoadDecisionPending;
      steps.push({ exercise, set, decision });
      if (steps.length === 2) break;
    }
    if (steps.length === 2) break;
  }
  const current = steps.at(0);
  const alternate = current && partnerStep(session, current.exercise, current.set);
  return {
    current,
    following: alternate ?? steps.at(1),
    requiredDone: !remaining.some(exercise => required.has(exercise)),
  };
}
