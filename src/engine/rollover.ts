import type { ProfileSchedule, WorkoutSession } from '../types';
import {
  ALL_SLOTS, addDays, catchUp, doneSlots, fromDateKey, isDateKey, isValidSchedule,
  mondayOf, slotDate, slotKey, todayKey, type Slot,
} from './schedule';

const keyOf = (slot: Slot) => slotKey(slot.week, slot.day);
const dayOf = (date: string) => (fromDateKey(date).getDay() + 6) % 7;
const dateOf = (plan: ProfileSchedule, slot: Slot) => slotDate(plan, slot.week, slot.day);

function checkDate(date: string) {
  if (!isDateKey(date)) throw new Error('Choose a date within the supported calendar range.');
}

function occupied(history: WorkoutSession[]) {
  return new Set(history.filter(s => !s.isDemo && s.workoutKind !== 'custom' &&
    (s.status === 'completed' || s.status === 'partial')).map(s => todayKey(s.completedTime ?? s.startTime)));
}

/** Reserve all regular dates first. A missed workout can only add a session on a free day. */
function placeExtras(
  plan: ProfileSchedule, history: WorkoutSession[], allHistory: WorkoutSession[], queue: Slot[], start: string,
): ProfileSchedule {
  if (!queue.length) return plan;
  const done = doneSlots(history);
  const queued = new Set(queue.map(keyOf));
  const taken = occupied(allHistory);
  const used = new Set<string>();
  const count = new Map<string, number>();
  const extras = new Set(plan.rollovers ?? []);
  for (const slot of ALL_SLOTS) {
    const key = keyOf(slot);
    const record = done.get(key);
    if (queued.has(key) || record?.status === 'skipped') continue;
    const scheduled = dateOf(plan, slot);
    const date = record?.date ?? scheduled;
    const week = mondayOf(date);
    taken.add(date);
    count.set(week, (count.get(week) ?? 0) + 1);
    if (extras.has(key) || record?.rollover || (record && mondayOf(scheduled) < week)) used.add(week);
  }
  const moves = { ...plan.moves };
  let cursor = start;
  for (const slot of queue) {
    for (;;) {
      checkDate(cursor);
      const week = mondayOf(cursor);
      if (used.has(week) || (count.get(week) ?? 0) >= 5) {
        cursor = addDays(week, 7);
      } else if (plan.days.includes(dayOf(cursor)) || taken.has(cursor)) {
        cursor = addDays(cursor, 1);
      } else {
        used.add(week);
        moves[keyOf(slot)] = cursor;
        extras.add(keyOf(slot));
        break;
      }
    }
  }
  return { ...plan, moves, rollovers: [...extras] };
}

/**
 * A read-only projection of a saved calendar. Advance only unfinished sessions
 * from weeks that have ended, including a missed rollover. No writes on launch.
 */
export function rollMissed(
  plan: ProfileSchedule, history: WorkoutSession[], today: string, allHistory = history,
): ProfileSchedule {
  if (!plan.autoRollover) return plan;
  const monday = mondayOf(today);
  const done = doneSlots(history);
  const queue = ALL_SLOTS.filter(slot => !done.has(keyOf(slot)) && dateOf(plan, slot) < monday)
    .sort((a, b) => dateOf(plan, a).localeCompare(dateOf(plan, b)));
  return placeExtras(plan, history, allHistory, queue, today);
}

/** Explicitly defer one missed session from the Move sheet, even before Sunday ends. */
export function rollOne(
  plan: ProfileSchedule, history: WorkoutSession[], today: string, slot: Slot, allHistory = history,
): ProfileSchedule | null {
  if (dateOf(plan, slot) >= today || doneSlots(history).has(keyOf(slot))) return null;
  const nextWeek = addDays(mondayOf(dateOf(plan, slot)), 7);
  return placeExtras(plan, history, allHistory, [slot], nextWeek < today ? today : nextWeek);
}

/**
 * Find unfinished work carried from a partially logged week. Older realignments
 * sometimes already moved that week's last lift onto a regular training date.
 * An entirely untouched week is still a regular week, even after a long break.
 */
export function rolloverCandidates(plan: ProfileSchedule, history: WorkoutSession[], today: string): Slot[] {
  const done = doneSlots(history);
  const active = ALL_SLOTS.filter(s => !done.has(keyOf(s)));
  const first = active[0];
  if (!first) return [];
  const monday = mondayOf(today);
  const extras = active.filter(s => plan.rollovers?.includes(keyOf(s)) ||
    (plan.autoRollover && dateOf(plan, s) < monday));
  if (extras.length && extras.length < active.length) return extras;
  const week = active.filter(s => s.week === first.week);
  if (week.length === 4 || first.week === 12 || week.length === active.length) return [];
  const dates = [1, 2, 3, 4].map(day => done.get(slotKey(first.week, day))?.date).filter(Boolean) as string[];
  if (!dates.length || dates.some(date => date >= monday)) return [];
  return week.length === 1 || week.every(slot => dateOf(plan, slot) < monday) ? week : [];
}

/**
 * A normal calendar week has separate Day 1, 2, 3 and 4 positions. Advance
 * each through the workbook independently, skipping only slots in history.
 * An extra press therefore cannot consume the squat or bench position.
 */
export function realignCalendar(
  plan: ProfileSchedule, history: WorkoutSession[], today: string, date: string | null = null,
  allHistory = history, rollover = plan.autoRollover ?? true,
): ProfileSchedule {
  if (date !== null || !rollover) {
    const regular = catchUp(plan, history, today, date, allHistory);
    const result = { ...regular };
    if (date === null) result.autoRollover = false;
    delete result.rollovers;
    return result;
  }
  if (!isValidSchedule(plan)) throw new Error('Reopen the app to load a valid training calendar.');
  checkDate(today);
  const done = doneSlots(history);
  const pending = ALL_SLOTS.filter(s => !done.has(keyOf(s)));
  if (!pending.length) return plan;
  const carry = rolloverCandidates(plan, history, today);
  const extras = new Set(carry.map(keyOf));
  const regular = pending.filter(slot => !extras.has(keyOf(slot)));
  const monday = mondayOf(today);
  const taken = occupied(allHistory);
  const finishedExtras = [...done].filter(([key, info]) => info.rollover || plan.rollovers?.includes(key)).map(([key]) => key);
  const completedExtraThisWeek = finishedExtras.some(key => mondayOf(done.get(key)!.date) === monday);
  // If a week is already underway, keep the existing resume behavior rather
  // than leapfrogging the first lift just because its weekday has passed.
  const firstDate = addDays(monday, plan.days[pending[0].day - 1]);
  if (!carry.length && !completedExtraThisWeek && (firstDate < today || taken.has(firstDate) || pending.length < 4 ||
      [...done.values()].some(r => mondayOf(r.date) === monday))) {
    const result = { ...catchUp(plan, history, today, null, allHistory), autoRollover: true };
    if (finishedExtras.length) result.rollovers = finishedExtras;
    else delete result.rollovers;
    return result;
  }
  const used = new Set<number>();
  for (const slot of ALL_SLOTS) {
    const record = done.get(keyOf(slot));
    if (record && record.status !== 'skipped' && mondayOf(record.date) === monday &&
        !finishedExtras.includes(keyOf(slot))) used.add(slot.day);
  }
  const anchor = addDays(monday, -7 * ((regular[0]?.week ?? pending[0].week) - 1));
  const next: ProfileSchedule = { ...plan, anchor, moves: { ...plan.moves }, autoRollover: true };
  if (finishedExtras.length) next.rollovers = finishedExtras;
  else delete next.rollovers;
  for (const slot of pending) delete next.moves[keyOf(slot)];
  const cursors = plan.days.map((offset, i) => {
    const start = addDays(monday, offset);
    return start < today || used.has(i + 1) ? addDays(start, 7) : start;
  });
  for (const slot of regular) {
    const index = slot.day - 1;
    let target = cursors[index];
    while (taken.has(target)) target = addDays(target, 7);
    checkDate(target);
    if (dateOf(next, slot) !== target) next.moves[keyOf(slot)] = target;
    cursors[index] = addDays(target, 7);
  }
  const result = placeExtras(next, history, allHistory, carry, today);
  if (!isValidSchedule(result)) throw new Error('Choose a date within the supported calendar range.');
  return result;
}
