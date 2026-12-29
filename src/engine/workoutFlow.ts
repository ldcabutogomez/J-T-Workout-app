import { pairedWith, partnerStep } from './supersets';
import type { LoggedExercise, LoggedSet, WorkoutSession } from '../types';
import { requiredExercises } from './extras';

export interface WorkoutStep {
  exercise: LoggedExercise;
  set: LoggedSet;
  decision: boolean;
}

/** A repetition is a draft edit. Never borrow a weight from a different exercise,
 * a top set before a back-off or a heavier stage of a drop set. */
export function repeatValues(exercise: LoggedExercise, index: number) {
  const row = exercise.sets[index];
  if (!row || row.completed || row.customMode === 'drop' || exercise.manualLoadDecisionPending) return;
  for (let previous = index - 1; previous >= 0; previous--) {
    const source = exercise.sets[previous];
    if (!source.completed) continue;
    if (source.unit !== row.unit || (row.type === 'backoff' && source.type !== 'backoff')) return;
    const { load, actualReps: reps } = source;
    if (load == null || !Number.isFinite(load) || load < 0 || reps == null || !Number.isInteger(reps) || reps < 0) return;
    return { load, reps };
  }
}

/** Navigation is a projection of committed work. It never rearranges or completes sets. */
export function workoutFlow(session: WorkoutSession, preferredSlotId?: string, deferred: readonly string[] = []) {
  const required = new Set(requiredExercises(session));
  const remaining = session.exercises.filter(exercise => exercise.sets.some(set => !set.completed));
  // Busy stations wait in tap order within their required/optional group.
  // Keep both halves of a superset together even if a rotation was in flight.
  const queued = new Set<LoggedExercise>();
  if (!session.isEditingCompleted) {
    const byId = new Map(remaining.map(exercise => [exercise.slotId, exercise]));
    for (const id of deferred) {
      const exercise = byId.get(id);
      if (!exercise) continue;
      queued.add(exercise);
      const pair = pairedWith(session, id);
      const partner = pair && byId.get(pair);
      if (partner) queued.add(partner);
    }
  }
  const available = remaining.filter(exercise => !queued.has(exercise));
  const preferred = preferredSlotId
    ? remaining.find(exercise => exercise.slotId === preferredSlotId)
    : available.find(exercise => exercise.slotId === session.supersetNext);
  const ordered = [...available, ...queued].filter(exercise => exercise !== preferred);
  const order = [
    ...(preferred ? [preferred] : []),
    ...ordered.filter(exercise => required.has(exercise)),
    ...ordered.filter(exercise => !required.has(exercise)),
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
  const partnerId = current && pairedWith(session, current.exercise.slotId);
  const outsideCurrent = (exercise: LoggedExercise) => exercise !== current?.exercise && exercise.slotId !== partnerId;
  return {
    current,
    waiting: [...queued].filter(outsideCurrent).map(exercise => exercise.slotId),
    canDefer: !!current && !session.isEditingCompleted && remaining.some(exercise =>
      outsideCurrent(exercise) && (!required.has(current.exercise) || required.has(exercise))),
    following: alternate ?? steps.at(1),
    requiredDone: !remaining.some(exercise => required.has(exercise)),
  };
}
