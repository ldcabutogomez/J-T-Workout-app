import type { WorkoutSession } from '../types';
import { isWorkoutPaused } from '../lib/workoutTimer';
import { workoutFlow } from './workoutFlow';

/** Sequence scoped to one pair of join times. No equipment or set details leave the phone. */
export interface Handoff { peerJoinedAt: number; sequence: number }

export interface LiveProgress {
  exercise: string;
  exerciseDone: number;
  exerciseTotal: number;
  done: number;
  total: number;
  paused: boolean;
  updatedAt: number;
  rotation?: { joinedAt: number; lastSetAt: number; handoff?: Handoff };
}

export const freshProgress = (progress: LiveProgress | undefined, now: number) =>
  progress && Math.abs(now - progress.updatedAt) <= 90_000 ? progress : undefined;

export function liveProgress(session: WorkoutSession | null, owner: string, now: number, slot?: string, joinedAt?: number, handoff?: Handoff): LiveProgress | undefined {
  if (!session || session.profileId !== owner || session.isDemo || session.isEditingCompleted || session.status !== 'active') return;
  const focus = session.timer?.pausedSlotId ?? slot;
  const current = workoutFlow(session, focus).current?.exercise ??
    session.exercises.find(row => row.slotId === focus) ?? session.exercises.at(-1);
  if (!current) return;
  const sets = session.exercises.flatMap(e => e.sets);
  const logged = sets.filter(s => s.completed);
  // Only the last handoff after opting in is needed, never the individual set rows.
  const lastSetAt = joinedAt ? logged.reduce((last, row) =>
    row.timestamp && row.timestamp >= joinedAt && row.timestamp <= now ? Math.max(last, row.timestamp) : last, 0) : 0;
  return {
    exercise: current.exerciseName.slice(0, 60), exerciseDone: current.sets.filter(s => s.completed).length,
    exerciseTotal: current.sets.length, done: logged.length, total: sets.length, paused: isWorkoutPaused(session), updatedAt: now,
    ...(joinedAt && joinedAt <= now ? { rotation: { joinedAt, lastSetAt, ...(handoff && { handoff }) } } : {}),
  };
}

export function parseProgress(input: unknown): LiveProgress | undefined {
  if (!input || typeof input !== 'object') return;
  const { exercise, exerciseDone, exerciseTotal, done, total, paused, updatedAt, rotation } = input as LiveProgress;
  if (typeof exercise !== 'string' || !exercise.trim() || exercise.length > 60 || typeof paused !== 'boolean' ||
      !Number.isSafeInteger(updatedAt) || updatedAt <= 0 ||
      ![exerciseDone, exerciseTotal, done, total].every(n => Number.isInteger(n) && n >= 0 && n <= 10000) ||
      done > total || exerciseDone > exerciseTotal || exerciseDone > done || exerciseTotal > total) return;
  const progress: LiveProgress = { exercise, exerciseDone, exerciseTotal, done, total, paused, updatedAt };
  if (rotation) {
    const { joinedAt, lastSetAt } = rotation;
    if (Number.isSafeInteger(joinedAt) && joinedAt > 0 && joinedAt <= updatedAt &&
        Number.isSafeInteger(lastSetAt) && (lastSetAt === 0 || (lastSetAt >= joinedAt && lastSetAt <= updatedAt))) {
      progress.rotation = { joinedAt, lastSetAt };
      const h = rotation.handoff;
      if (h && Number.isSafeInteger(h.peerJoinedAt) && h.peerJoinedAt >= 0 &&
          Number.isInteger(h.sequence) && h.sequence >= 0 && h.sequence <= 1_000_000) {
        progress.rotation.handoff = { peerJoinedAt: h.peerJoinedAt, sequence: h.sequence };
      }
    }
  }
  return progress;
}

export function sharedSequence(rotation: LiveProgress['rotation'], peerJoinedAt?: number) {
  return rotation?.handoff && rotation.handoff.peerJoinedAt === peerJoinedAt ? rotation.handoff.sequence : 0;
}

// Both phones compute the same turn. Rejoining resets the handoff, undoing a set
// restores the previous turn, and logging out of order never blocks either person.
export function equipmentTurn(mine: LiveProgress, other: LiveProgress | undefined, me: string, partner: string) {
  if (!mine.rotation || !other?.rotation) return 'waiting';
  if (mine.paused || other.paused) return 'paused';
  if (mine.done === mine.total && other.done === other.total) return 'finished';
  if (mine.done === mine.total) return 'partner';
  if (other.done === other.total) return 'you';
  const ours = sharedSequence(mine.rotation, other.rotation.joinedAt);
  const theirs = sharedSequence(other.rotation, mine.rotation.joinedAt);
  if (mine.rotation.handoff && other.rotation.handoff && (ours || theirs)) {
    // Tied simultaneous handoffs use a stable device ordering, independent of local clocks.
    return (ours === theirs ? me < partner : ours < theirs) ? 'you' : 'partner';
  }
  const start = Math.max(mine.rotation.joinedAt, other.rotation.joinedAt);
  const myLast = Math.max(mine.rotation.lastSetAt, start - 1);
  const theirLast = Math.max(other.rotation.lastSetAt, start - 1);
  const iJoinedFirst = mine.rotation.joinedAt === other.rotation.joinedAt ? me < partner : mine.rotation.joinedAt < other.rotation.joinedAt;
  return (myLast === theirLast ? iJoinedFirst : myLast < theirLast) ? 'you' : 'partner';
}
