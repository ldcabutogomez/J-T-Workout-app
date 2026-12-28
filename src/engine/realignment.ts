import type { ProfileSchedule, UserProfile, WorkoutSession } from '../types';
import { historyForCycle, profileCycleId } from './cycles';
import {
  ALL_SLOTS, addDays, doneSlots, firstUndone, fromDateKey, isDateKey, isValidSchedule,
  mondayOf, slotDate, slotKey, todayKey, type Slot,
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

function weekDay(date: string) {
  return (fromDateKey(date).getDay() + 6) % 7;
}

/**
 * Project only unfinished slots. Keep explicit future exceptions where compatible with program order.
 * Use each day’s preferred weekday when ordered. For an out-of-order weekday configuration, take the
 * next preferred training date to avoid inadvertently stretching four sessions over several weeks.
 */
export function planRealignment(
  profile: UserProfile, history: WorkoutSession[], date: string, today = todayKey(), undo?: Position,
): Realignment {
  const current = positionOf(profile);
  const { schedule } = current;
  const mine = historyForCycle(history.filter(item => item.profileId === profile.id), profileCycleId(profile));
  const done = doneSlots(mine);
  const next = firstUndone(done);
  if (!next) throw new Error('All 48 workouts in this cycle are accounted for. No dates need to move.');
  const pending = ALL_SLOTS.filter(s => !done.has(slotKey(s.week, s.day)));
  const recorded = { completed: 0, partial: 0, skipped: 0 };
  for (const info of done.values()) recorded[info.status]++;

  // A duplicated slot can have more than one recorded date. Avoid them all, including earlier cycles.
  const occupied = new Set(history.filter(s => s.profileId === profile.id && !s.isDemo
    && s.workoutKind !== 'custom' && (s.status === 'completed' || s.status === 'partial'))
    .map(s => todayKey(s.completedTime ?? s.startTime)));
  const position: Position = undo ?? { ...current, currentWeek: next.week, currentDay: next.day };
  if (!undo) {
    if (!isDateKey(date) || date < today) throw new Error('Choose today or a valid future date.');
    if (occupied.has(date)) throw new Error('A workout was already logged on that date. Choose another date.');
    if (position.cycleCompleted) position.cycleCompleted = false;
    const ordered = schedule.days.every((day, i) => !i || day > schedule.days[i - 1]);
    const targets = new Map<string, string>();
    let last = date;
    for (const slot of pending) {
      const key = slotKey(slot.week, slot.day);
      const exception = schedule.moves[key];
      if (slot !== next) {
        if (exception && exception > last && !occupied.has(exception)) {
          last = exception;
        } else {
          do {
            last = addDays(last, 1);
            if (!isDateKey(last)) throw new Error('Choose a date within the supported calendar range.');
          } while (occupied.has(last) || (ordered ? weekDay(last) !== schedule.days[slot.day - 1] : !schedule.days.includes(weekDay(last))));
        }
      }
      targets.set(key, last);
    }

    // Prefer the anchor that represents the most new dates without overrides. Future weekday edits
    // then keep working. A tie keeps the existing anchor and all historical exceptions stay intact.
    const matches = new Map<string, number>([[schedule.anchor, 0]]);
    for (const { week, day } of pending) {
      const target = targets.get(slotKey(week, day))!;
      if (weekDay(target) !== schedule.days[day - 1]) continue;
      const candidate = addDays(mondayOf(target), -7 * (week - 1));
      matches.set(candidate, (matches.get(candidate) ?? 0) + 1);
    }
    const anchor = [...matches].sort((a, b) => b[1] - a[1])[0][0];
    const shifted = { ...schedule, anchor, moves: { ...schedule.moves } };
    const defaults = { ...shifted, moves: {} };
    for (const { week, day } of pending) {
      const key = slotKey(week, day);
      const target = targets.get(key)!;
      if (target === slotDate(defaults, week, day)) delete shifted.moves[key];
      else shifted.moves[key] = target;
    }
    if (!isValidSchedule(shifted)) throw new Error('Choose a date within the supported calendar range.');
    position.schedule = shifted;
  }

  const changes = pending.map(slot => ({
    slot, from: slotDate(schedule, slot.week, slot.day), to: slotDate(position.schedule, slot.week, slot.day),
  })).filter(change => change.from !== change.to);
  if (!changes.length && !undo) position.schedule = schedule;
  return { next, position, changes, recorded, remaining: pending.length };
}
