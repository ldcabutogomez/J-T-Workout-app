import type { ProfileSchedule, UserProfile, WorkoutSession } from '../types';
import { realignCalendar } from './rollover';
import { historyForCycle, profileCycleId } from './cycles';
import {
  ALL_SLOTS, doneSlots, firstUndone, isValidSchedule, slotDate, slotKey, todayKey, type Slot,
} from './schedule';

export type Position = Pick<UserProfile, 'currentWeek' | 'currentDay' | 'cycleCompleted'> & { schedule: ProfileSchedule };
export type DateChange = { slot: Slot; from: string; to: string };
export interface Realignment {
  next: Slot;
  position: Position;
  changes: DateChange[];
  recorded: Record<'completed' | 'partial' | 'skipped', number>;
  remaining: number;
}

export function positionOf(profile: UserProfile): Position {
  if (!profile.schedule || !isValidSchedule(profile.schedule)) {
    throw new Error('Reopen the app to load a valid calendar before realigning.');
  }
  return {
    currentWeek: profile.currentWeek, currentDay: profile.currentDay, schedule: profile.schedule,
    ...('cycleCompleted' in profile ? { cycleCompleted: profile.cycleCompleted } : {}),
  };
}

/** Deliberately copy only calendar fields. Even Undo must never replace the original profile. */
export function applyPosition(profile: UserProfile, position: Position): UserProfile {
  const changed = { ...profile, currentWeek: position.currentWeek, currentDay: position.currentDay, schedule: position.schedule };
  if ('cycleCompleted' in position) changed.cycleCompleted = position.cycleCompleted;
  else delete changed.cycleCompleted;
  return changed;
}

/**
 * Rebuild the regular training week and reserve any rollover separately.
 * An explicit start pins the first workout to that date.
 * Only the unfinished part of this cycle is ever re-dated.
 */
export function planRealignment(
  profile: UserProfile, history: WorkoutSession[], date: string | null = null, today = todayKey(), undo?: Position, rollover?: boolean,
): Realignment {
  const current = positionOf(profile);
  const { schedule } = current;
  const all = history.filter(item => item.profileId === profile.id);
  const mine = historyForCycle(all, profileCycleId(profile));
  const done = doneSlots(mine);
  const next = firstUndone(done);
  if (!next) throw new Error('All 48 workouts in this cycle are accounted for. No dates need to move.');
  const pending = ALL_SLOTS.filter(s => !done.has(slotKey(s.week, s.day)));
  const recorded = { completed: 0, partial: 0, skipped: 0 };
  for (const info of done.values()) recorded[info.status]++;

  const position: Position = undo ?? { ...current, currentWeek: next.week, currentDay: next.day };
  if (!undo) {
    if (position.cycleCompleted) position.cycleCompleted = false;
    position.schedule = realignCalendar(schedule, mine, today, date, all, rollover);
  }

  const changes = pending.map(slot => ({
    slot, from: slotDate(schedule, slot.week, slot.day), to: slotDate(position.schedule, slot.week, slot.day),
  })).filter(change => change.from !== change.to);
  if (!changes.length && !undo && schedule.autoRollover === position.schedule.autoRollover &&
      JSON.stringify(schedule.rollovers) === JSON.stringify(position.schedule.rollovers)) position.schedule = schedule;
  return { next, position, changes, recorded, remaining: pending.length };
}
