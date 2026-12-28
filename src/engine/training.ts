import type { UserProfile, WorkoutSession, WeightUnit } from '../types';
import { cycleNumber, cycleOf } from './cycles';
import { historyKey, historyLabel } from './extras';
import { countsTowardStats, validCompleted } from './sessionValidity';
import { e1rmSeries, type TrendPoint } from './trends';
import { addDays, mondayOf, todayKey } from './schedule';
import { EXERCISE_MUSCLES, MUSCLE_GROUPS, MUSCLE_LABELS } from './muscles';

export interface TrainingPreferences {
  accessoryIdeas?: boolean;
  monthlyGoal?: number;
}

export function cleanTraining(value: unknown): TrainingPreferences | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { accessoryIdeas, monthlyGoal } = value as TrainingPreferences;
  const result: TrainingPreferences = {};
  if (typeof accessoryIdeas === 'boolean') result.accessoryIdeas = accessoryIdeas;
  if (Number.isInteger(monthlyGoal) && monthlyGoal! >= 1 && monthlyGoal! <= 28) result.monthlyGoal = monthlyGoal;
  return Object.keys(result).length ? result : undefined;
}

/** Use a workout once, and only for its lifter. Active drafts and future dates never shape a trend. */
export function trainingHistory(history: WorkoutSession[], owner: string, now: number) {
  const sessions = new Map<string, WorkoutSession>();
  for (const row of history) {
    if (row.profileId !== owner || row.isEditingCompleted || !countsTowardStats(row) || !row.completedTime || row.completedTime > now) continue;
    if ((sessions.get(row.sessionId)?.updatedTime ?? -Infinity) < row.updatedTime) sessions.set(row.sessionId, row);
  }
  return [...sessions.values()].sort((a, b) => a.completedTime! - b.completedTime!);
}

/** Four distinct training dates, spanning at least two weeks. A drop isn't a plateau. */
export function possiblePlateau(points: TrendPoint[]) {
  const days = new Map<string, number>();
  for (const point of points) {
    const day = todayKey(point.at);
    if (point.value > 0) days.set(day, Math.max(days.get(day) ?? 0, point.value));
  }
  const recent = [...days.keys()].sort().slice(-4);
  if (recent.length < 4 || recent[3] < addDays(recent[0], 14) || recent[3] > addDays(recent[0], 56)) return false;
  const values = recent.map(date => days.get(date)!);
  return Math.max(...values) <= Math.min(...values) * 1.02;
}

/** Peak of the same exercise and notation in each six-week program block, latest block first. */
export function strengthBlocks(history: WorkoutSession[], movement: string, unit: WeightUnit) {
  const blocks = new Map<number, WorkoutSession[]>();
  for (const row of history) {
    if (row.workoutKind === 'custom' || !validCompleted(row)) continue;
    const index = (cycleNumber(cycleOf(row)) - 1) * 2 + (row.week > 6 ? 1 : 0);
    const sessions = blocks.get(index) ?? [];
    sessions.push(row);
    blocks.set(index, sessions);
  }
  return [...blocks].sort(([a], [b]) => b - a).flatMap(([index, rows]) => {
    const points = e1rmSeries(rows, movement, unit);
    if (!points.length) return [];
    return [{
      cycle: Math.floor(index / 2) + 1, block: (index % 2) + 1, sessions: points.length,
      best: Math.max(...points.map(point => point.value)),
    }];
  });
}

/** Work sets by muscle, in the same primary/secondary weighting as the body map. */
export function weeklyMuscles(history: WorkoutSession[], now: number) {
  const monday = mondayOf(todayKey(now));
  const prior = addDays(monday, -7);
  const totals = new Map(MUSCLE_GROUPS.map(group => [group, { name: MUSCLE_LABELS[group], current: 0, previous: 0 }]));
  for (const row of history) {
    if (!countsTowardStats(row) || !row.completedTime || row.completedTime > now) continue;
    const when = todayKey(row.completedTime);
    if (when < prior) continue;
    const period = when >= monday ? 'current' : 'previous';
    for (const exercise of row.exercises) {
      const mapping = EXERCISE_MUSCLES[exercise.exerciseId.replace(/^custom-/, '')];
      if (!mapping?.primary) continue;
      const count = exercise.sets.filter(set => set.completed && (set.actualReps ?? 0) > 0).length;
      for (const group of mapping.primary) totals.get(group)![period] += count;
      for (const group of mapping.secondary) totals.get(group)![period] += count * 0.5;
    }
  }
  return [...totals.values()].filter(row => row.current || row.previous)
    .sort((a, b) => b.current - a.current || b.previous - a.previous || a.name.localeCompare(b.name));
}

/** Advice is separate from load suggestions and never writes to a prescription or training max. */
export function accessoryIdeas(history: WorkoutSession[], profile: UserProfile) {
  if (profile.training?.accessoryIdeas !== true) return [];
  type Exposure = { at: number; label: string; reps: number; load: number; ready: boolean };
  const exposures = new Map<string, Exposure[]>();
  for (const row of history) {
    if (row.profileId !== profile.id || !validCompleted(row) || row.workoutKind === 'custom') continue;
    const seen = new Set<string>();
    for (const exercise of row.exercises) {
      if (!exercise.isExtra && !exercise.tier.startsWith('T3')) continue;
      const movement = historyKey(exercise);
      if (seen.has(movement)) continue;
      seen.add(movement);
      const first = exercise.sets[0];
      if (!first?.completed || first.unit !== profile.unit || first.load === null || first.actualReps === null || first.actualReps < 1) continue;
      const ready = first.prescribedReps > 0 && first.actualReps >= first.prescribedReps && first.rir != null && first.rir >= 2;
      const list = exposures.get(movement) ?? [];
      list.push({ at: row.completedTime!, label: historyLabel(exercise, true), load: first.load, reps: first.actualReps, ready });
      exposures.set(movement, list);
    }
  }
  return [...exposures.entries()].flatMap(([movement, list]) => {
    const [last, prior] = list.sort((a, b) => b.at - a.at);
    if (!prior || todayKey(prior.at) === todayKey(last.at)) return [];
    const increase = last.load === prior.load && last.ready && prior.ready;
    return [{ movement, ...last, increase }];
  }).sort((a, b) => Number(b.increase) - Number(a.increase) || b.at - a.at || a.label.localeCompare(b.label));
}
