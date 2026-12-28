import { canonicalExtraId, isLowerAccessory } from '../program/extraCatalog';
import { EXERCISE_CATALOG } from '../program/exerciseCatalog';
import { loadNotationFor } from '../program/loadNotation';
import { findTopSet } from './extras';
import type { LoggedExercise, LoadNotation, ProgramSetPrescription, TrainingMaxKey, UserProfile, WeightUnit, WorkoutSession } from '../types';
import { normalizeWeight, resolveTrainingMax, roundLoad } from './jnt2Engine';

/** Epley estimate: the load you could lift for `reps`, given a one-rep max. */
const loadForReps = (oneRm: number, reps: number) => oneRm / (1 + reps / 30);

/**
 * Starting load for a lifter-chosen "Find nRM" set. The workbook defines a training max as an estimated
 * daily 2RM, so estimate the 1RM from it and scale to the target reps. Approximate by design: the
 * lifter edits it, and it never replaces the workbook's own percentage formulas.
 */
export function suggestRmLoad(trainingMax: number, targetReps: number, increment: number): number {
  const oneRm = trainingMax * (1 + 2 / 30);
  return roundLoad(loadForReps(oneRm, Math.max(1, targetReps)), increment);
}

export function suggestRmLoadFor(
  profile: UserProfile,
  suggestFrom: NonNullable<ProgramSetPrescription['suggestFrom']>,
  targetReps: number,
): number | null {
  const { value } = resolveTrainingMax(profile, suggestFrom.key as TrainingMaxKey, suggestFrom.block, suggestFrom.variationId);
  return value === null ? null : suggestRmLoad(value, targetReps, profile.equipmentIncrement);
}

/** Sessions that carry real logged work (finished or partial), newest first. */
function usableHistory(history: WorkoutSession[], excludeSessionId?: string): WorkoutSession[] {
  return history
    .filter((s) => s.sessionId !== excludeSessionId
      && (s.status === 'completed' || s.status === 'partial')
      && !s.isSkipped && !s.isDemo)
    .sort((a, b) => (b.completedTime ?? b.startTime) - (a.completedTime ?? a.startTime));
}

/** Unknown or differently measured loads are never used as a starting weight for these accessories. */
export function matchesAccessoryHistory(exercise: LoggedExercise, id: string, notation: LoadNotation): boolean {
  return notation !== 'unspecified' && exercise.loadNotation === notation
    && (exercise.exerciseId === id || canonicalExtraId(exercise.exerciseId) === id);
}

/**
 * Starting load for an exercise the workbook leaves to the lifter: the most recent logged top set for
 * that exercise, rescaled to today's rep target. Null the first time the exercise appears.
 */
export function suggestFromHistory(
  exerciseId: string,
  targetReps: number,
  history: WorkoutSession[],
  unit: WeightUnit,
  increment: number,
  notation?: LoadNotation,
): number | null {
  const id = canonicalExtraId(exerciseId);
  const accessory = isLowerAccessory(id);
  const measurement = notation ?? loadNotationFor(id, EXERCISE_CATALOG[id]?.name ?? exerciseId);
  for (const session of usableHistory(history)) {
    for (const exercise of session.exercises) {
      if (accessory ? !matchesAccessoryHistory(exercise, id, measurement) : exercise.exerciseId !== exerciseId) continue;
      const top = findTopSet(exercise, (set) => set.completed && set.load !== null && set.actualReps !== null && set.actualReps > 0 && set.load > 0);
      if (!top || top.load === null || top.actualReps === null) continue;
      const load = normalizeWeight(top.load, top.unit, unit);
      const oneRm = load * (1 + top.actualReps / 30);
      return roundLoad(loadForReps(oneRm, Math.max(1, targetReps)), increment);
    }
  }
  return null;
}

/** What was actually logged last time for this exact exercise: the facts, not an estimate. */
export interface LastLogged {
  load: number;
  reps: number;
  unit: WeightUnit;
  completedAt: number;
  /** As recorded with the session; sessions from before notation was tracked are 'unspecified'. */
  notation: LoadNotation;
}

export function lastLoggedFor(exerciseId: string, history: WorkoutSession[], notation?: LoadNotation): LastLogged | null {
  const id = canonicalExtraId(exerciseId);
  const accessory = isLowerAccessory(id);
  for (const session of usableHistory(history)) {
    for (const exercise of session.exercises) {
      if (accessory ? canonicalExtraId(exercise.exerciseId) !== id : exercise.exerciseId !== exerciseId) continue;
      if (notation && (exercise.loadNotation ?? 'unspecified') !== notation) continue;
      const top = findTopSet(exercise, (set) => set.completed && set.load !== null && set.actualReps !== null && set.actualReps > 0 && set.load > 0);
      if (!top || top.load === null || top.actualReps === null) continue;
      return { load: top.load, reps: top.actualReps, unit: top.unit, completedAt: session.completedTime ?? session.startTime, notation: exercise.loadNotation ?? 'unspecified' };
    }
  }
  return null;
}
