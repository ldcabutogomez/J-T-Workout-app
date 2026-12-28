import type { LoggedExercise, LoggedSet, WeightUnit, WorkoutSession } from '../types';
import { countsTowardStats } from './sessionValidity';

export type Movement = Pick<LoggedExercise, 'exerciseId' | 'exerciseName' | 'loadNotation'> & { unit?: WeightUnit };
type RecordedSet = LoggedSet & { load: number; actualReps: number };
export type MovementDay = {
  id: string;
  date: number;
  notes: string[];
  sets: RecordedSet[];
  top?: RecordedSet;
};

function heaviest(sets: RecordedSet[]) {
  return sets.reduce<RecordedSet | undefined>((best, set) => {
    if (set.actualReps <= 0) return best;
    if (!best || set.load > best.load || (set.load === best.load && set.actualReps > best.actualReps)) return set;
    return best;
  }, undefined);
}

/** Only compare the exact movement and logged weight convention. Never guess at old records. */
export function movementHistory(history: WorkoutSession[], profileId: string, movement: Movement, unit: WeightUnit,
  omitSession?: string, now = Date.now()) {
  const days: MovementDay[] = [];
  const seen = new Set<string>();
  const notation = movement.loadNotation ?? 'unspecified';
  for (const session of history) {
    if (session.profileId !== profileId || session.sessionId === omitSession || session.isEditingCompleted
      || seen.has(session.sessionId) || !countsTowardStats(session) || !session.completedTime
      || session.completedTime > now) continue;
    const exercises = session.exercises.filter(ex => ex.exerciseId === movement.exerciseId
      && (ex.loadNotation ?? 'unspecified') === notation);
    const sets = exercises.flatMap(ex => ex.sets).filter((set): set is RecordedSet =>
      set.completed && set.unit === unit && set.load !== null && Number.isFinite(set.load) && set.load >= 0
      && set.actualReps !== null && Number.isInteger(set.actualReps) && set.actualReps >= 0);
    if (!sets.length) continue;
    seen.add(session.sessionId);
    days.push({
      id: session.sessionId, date: session.completedTime, sets, top: heaviest(sets),
      notes: exercises.flatMap(ex => ex.userNote ? [ex.userNote] : []),
    });
  }
  days.sort((a, b) => b.date - a.date);
  const best = heaviest(days.flatMap(day => day.sets));
  const since = new Date(now);
  since.setDate(since.getDate() - 28);
  const recent = days.filter(day => day.date >= since.getTime() && day.top);
  const first = recent.at(-1)?.top;
  const latest = recent.at(0)?.top;
  // Same-rep comparisons avoid presenting a change of rep target as progress.
  const comparable = latest && recent.slice(1).reverse().flatMap(day => {
    const set = heaviest(day.sets.filter(s => s.actualReps === latest.actualReps));
    return set ? [set] : [];
  }).at(0);
  let trend: { measure: 'reps' | 'load'; value: number; at: number } | undefined;
  if (latest && comparable && comparable.load > 0 && latest.load > 0) {
    trend = { measure: 'load', value: 100 * (latest.load / comparable.load - 1), at: latest.actualReps };
  } else if (recent.length >= 2 && first && latest && first.load === 0 && latest.load === 0 && notation === 'added_bodyweight') {
    trend = { measure: 'reps', value: latest.actualReps - first.actualReps, at: 0 };
  }
  return { days, best, trend };
}
