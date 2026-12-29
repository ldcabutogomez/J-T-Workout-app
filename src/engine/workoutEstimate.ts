import type { WorkoutSession } from '../types';
import { workoutElapsedMs } from '../lib/workoutTimer';
import { countCompletedSets, loggedDurationMs } from './achievements';
import { validCompleted } from './sessionValidity';

const MINUTE = 60_000;

function comparable(current: WorkoutSession, prior: WorkoutSession): boolean {
  if (prior.profileId !== current.profileId || prior.sessionId === current.sessionId
    || !validCompleted(prior) || prior.isEditingCompleted || prior.completedTime! > current.startTime) return false;
  if (current.workoutKind === 'custom') {
    return Boolean(current.customTemplateId) && prior.workoutKind === 'custom'
      && prior.customTemplateId === current.customTemplateId;
  }
  return prior.workoutKind !== 'custom' && prior.day === current.day;
}

/** Median active milliseconds per set across the last five comparable workouts. */
export function historicalSetPace(session: WorkoutSession, history: WorkoutSession[]): number | null {
  const samples: number[] = [];
  const seen = new Set<string>();
  const recent = history.filter(prior => comparable(session, prior)).sort((a, b) => b.completedTime! - a.completedTime!);
  for (const prior of recent) {
    if (seen.has(prior.sessionId)) continue;
    const count = countCompletedSets(prior);
    if (!count || !prior.exercises.every(ex => ex.sets.every(set => set.completed))) continue;
    const duration = loggedDurationMs(prior);
    const pace = duration / count;
    // Ignore bulk entry, invalid timers and sessions left running overnight.
    if (!Number.isFinite(pace) || pace < 5_000 || pace > 15 * MINUTE || duration > 6 * 60 * MINUTE) continue;
    samples.push(pace);
    seen.add(prior.sessionId);
    if (samples.length === 5) break;
  }
  if (samples.length < 2) return null;
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2;
}

export type WorkoutEstimateResult =
  | { state: 'learning'; paused: boolean }
  | { state: 'timed'; remainingMs: number; finishAt: number | null };

/** Include all listed work in the time budget, independent of how much earns program credit. */
export function estimateWorkout(session: WorkoutSession, pace: number | null, now: number): WorkoutEstimateResult | null {
  if (session.status !== 'active' || session.isEditingCompleted || session.isDemo) return null;
  const sets = session.exercises.flatMap(ex => ex.sets);
  const done = sets.filter(set => set.completed);
  const remaining = sets.length - done.length;
  if (!remaining) return null;
  const paused = session.timer?.runningSince === null;
  if (pace === null) return { state: 'learning', paused };

  const elapsed = workoutElapsedMs(session, now);
  // Older drafts have wall-clock timestamps only. Recover the offset for the current
  // running segment and cap earlier estimates at the time already accumulated.
  const { timer } = session;
  const atLastLog = Math.min(elapsed, done.reduce((last, set) => {
    if (set.activeElapsedMs !== undefined) return Math.max(last, set.activeElapsedMs);
    if (set.timestamp === undefined) return last;
    const offset = timer?.runningSince != null && set.timestamp >= timer.runningSince
      ? timer.accumulatedMs + set.timestamp - timer.runningSince
      : Math.min(timer?.accumulatedMs ?? elapsed, set.timestamp - session.startTime);
    return Math.max(last, offset);
  }, 0));
  // Let today's pace influence the forecast only after a few sets. Cap its effect at 12.5%.
  const observed = done.length >= 3 && atLastLog > 0 ? atLastLog / done.length : pace;
  const blended = pace * 0.75 + Math.max(pace * 0.5, Math.min(pace * 1.5, observed)) * 0.25;
  // Count down the current interval without assuming another set was completed.
  const interval = Math.min(elapsed - atLastLog, blended * 0.9);
  const remainingMs = Math.round(remaining * blended - interval);
  return { state: 'timed', remainingMs, finishAt: paused ? null : now + remainingMs };
}
