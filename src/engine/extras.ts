import { isLowerAccessory } from '../program/extraCatalog';
import { NOTATION_LABEL } from '../program/loadNotation';
import type { LoadNotation, LoggedExercise, LoggedSet, WorkoutSession } from '../types';

/**
 * An extra is an exercise the lifter adds to a workout on their own ("a la carte"): it lives only in
 * `session.exercises`, never in the prescription snapshot, and it never changes whether the workout counts as
 * finished or how much weekly credit it earns.
 */
export const EXTRA_SLOT_PREFIX = 'extra-';
export const EXTRA_TIER = 'T3d' as const;

export const isExtra = (exercise: Pick<LoggedExercise, 'isExtra'>): boolean => exercise.isExtra === true;

type RecordedMovement = Pick<LoggedExercise, 'exerciseId' | 'loadNotation'>;

/** Only a comparison key. Keep the canonical movement id on the record and in muscle maps. */
export function historyKey({ exerciseId, loadNotation }: RecordedMovement): string {
  return isLowerAccessory(exerciseId) ? `${exerciseId}:${loadNotation ?? 'unspecified'}` : exerciseId;
}

const PICKER_NOTATION: Record<LoadNotation, string> = {
  added_bodyweight: 'Added', barbell_total: 'Barbell', per_dumbbell: 'Dumbbells',
  machine_stack: 'Machine', cable_stack: 'Cable', unspecified: 'Unknown',
};

/** Use only what the workout recorded. Older logs don't imply today's equipment or rep convention. */
export function historyLabel(exercise: RecordedMovement & Pick<LoggedExercise, 'exerciseName'>, picker = false): string {
  if (!isLowerAccessory(exercise.exerciseId)) return exercise.exerciseName;
  const notation = exercise.loadNotation ?? 'unspecified';
  // Show equipment first in a narrow select where the end of a long name may be clipped.
  if (picker) return `${PICKER_NOTATION[notation]} · ${exercise.exerciseName}`;
  const equipment = notation === 'added_bodyweight' ? 'added load (0 = bodyweight)' : NOTATION_LABEL[notation];
  const unilateral = exercise.exerciseId === 'bulgarian-split-squat' && notation !== 'unspecified';
  return `${exercise.exerciseName} · ${equipment}${unilateral ? ' · reps per leg' : ''}`;
}

/** The program's own exercises: everything that decides completion, credit and progress. */
export const programExercises = (session: Pick<WorkoutSession, 'exercises'>): LoggedExercise[] =>
  session.exercises.filter((exercise) => !isExtra(exercise));

/** Exercises that decide completion/progress. Custom workouts intentionally use their full exercise list. */
export const requiredExercises = (session: Pick<WorkoutSession, 'exercises'> & { workoutKind?: string }): LoggedExercise[] =>
  session.workoutKind === 'custom' ? session.exercises : programExercises(session);

/**
 * The set that stands for an exercise in PRs, "last time" and records. A program lift uses its first logged
 * RM or test set. An extra or custom straight-set lower replacement uses its heaviest logged set (ties go
 * to more reps). `usable` is the caller's own test of a logged set (completed, reps and load present, ...).
 */
export function findTopSet(exercise: LoggedExercise, usable: (set: LoggedSet) => boolean): LoggedSet | undefined {
  const candidates = exercise.sets.filter(usable);
  const lower = isLowerAccessory(exercise.exerciseId);
  const manual = lower && exercise.swappedFrom && exercise.sets[0]?.type === 'straight';
  if (!isExtra(exercise) && !manual) return candidates.find((set) => set.type === 'rm_target' || set.type === 'test');
  // A failed accessory attempt stays in the log but cannot set a record.
  return candidates
    .filter((set) => set.type === 'straight' && (!lower || (set.actualReps ?? 0) > 0))
    .sort((a, b) => (b.load ?? 0) - (a.load ?? 0) || (b.actualReps ?? 0) - (a.actualReps ?? 0))[0];
}
