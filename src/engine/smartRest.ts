import type { LoggedExercise, LoggedSet, TierType, UserProfile, WorkoutSession } from '../types';
import { isWorkoutPaused } from '../lib/workoutTimer';
import { requiredExercises } from './extras';
import { pairedWith } from './supersets';

export const MIN_REST = 5;
export const MAX_REST = 1800;
export const validRestSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_REST && value <= MAX_REST;

export function cleanRestPreferences(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const entries = Object.entries(value).filter(([id, seconds]) =>
    id.trim() && !Object.hasOwn(Object.prototype, id) && validRestSeconds(seconds));
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export const defaultRestSeconds = (tier: TierType) => tier === 'T1' ? 240 : tier.startsWith('T2') ? 150 : 90;

function finishedMovement(exercise: LoggedExercise, set: LoggedSet) {
  return set.completed && (set.customMode !== 'drop'
    || !exercise.sets.some(s => s.dropGroupId === set.dropGroupId && !s.completed));
}

// Count each full drop group once. Unpaired work done before pairing never closes a round.
function pairedMoves(exercise: LoggedExercise, other: LoggedExercise) {
  return new Set(exercise.sets
    .filter(set => set.restPartnerSlotId === other.slotId && finishedMovement(exercise, set))
    .map(set => set.customMode === 'drop' ? set.dropGroupId : set.setId)).size;
}

/** Undefined leaves a manual timer alone. Zero clears the previous automatic interval. */
export function automaticRestSeconds(
  profile: UserProfile | null, session: WorkoutSession, slotId: string, setId: string,
): number | undefined {
  if (!profile?.autoStartRest || session.status !== 'active' || session.isEditingCompleted || isWorkoutPaused(session)) return;
  const exercise = session.exercises.find(ex => ex.slotId === slotId);
  const set = exercise?.sets.find(row => row.setId === setId);
  if (!exercise || !set?.completed) return;
  // Ad hoc extras can keep adding sets even after all required work is done.
  const extra = exercise.isExtra && session.workoutKind !== 'custom';
  if (!extra && !requiredExercises(session).some(ex => ex.sets.some(row => !row.completed))) return 0;
  if (!finishedMovement(exercise, set)) return 0;
  const partnerId = pairedWith(session, slotId);
  const partner = session.exercises.find(ex => ex.slotId === partnerId);
  const closesRound = partner && pairedMoves(exercise, partner) <= pairedMoves(partner, exercise);
  if (partner && !closesRound && partner.sets.some(row => !row.completed)) return 0;

  const prefs = profile.restSecondsByExercise;
  const own = prefs?.[exercise.exerciseId];
  if (validRestSeconds(own)) return own;
  // Prefer the closing movement's override, then the other movement's override for a paired round.
  const other = closesRound && prefs?.[partner.exerciseId];
  if (validRestSeconds(other)) return other;
  return defaultRestSeconds(exercise.tier);
}
