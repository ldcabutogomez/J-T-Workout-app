import type { ProfileSchedule, UserProfile, WorkoutSession } from '../types';
import { getDayPrescription } from '../program/prescriptions';
import { sessionCredit } from './sessionValidity';

/**
 * The program calendar. A workout is a (week, day) slot; its date is the schedule anchor plus the day's
 * weekday offset, unless the lifter dragged it somewhere. Whether a slot is done always comes from history,
 * never from the date, so doing workouts out of order is safe.
 */

export type DateKey = string; // local calendar date, YYYY-MM-DD
export type SlotKey = string; // 'W3D2'

export const DEFAULT_DAYS = [0, 1, 3, 4]; // Mon, Tue, Thu, Fri
export const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const pad = (n: number) => String(n).padStart(2, '0');

export const toDateKey = (date: Date): DateKey => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** Parsed at local noon so a daylight-saving change can never move the date. */
export const fromDateKey = (key: DateKey): Date => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};
export const todayKey = (now: number = Date.now()): DateKey => toDateKey(new Date(now));

export function addDays(key: DateKey, days: number): DateKey {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + days);
  return toDateKey(d);
}

export function mondayOf(key: DateKey): DateKey {
  const d = fromDateKey(key);
  return addDays(key, -((d.getDay() + 6) % 7));
}

export const isDateKey = (value: unknown): value is DateKey =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateKey(fromDateKey(value)) === value;

export const slotKey = (week: number, day: number): SlotKey => `W${week}D${day}`;
export function parseSlotKey(key: string): { week: number; day: number } | null {
  const m = /^W(\d{1,2})D([1-4])$/.exec(key);
  if (!m) return null;
  const week = Number(m[1]);
  return week >= 1 && week <= 12 ? { week, day: Number(m[2]) } : null;
}

export interface Slot { week: number; day: number }

/** A rollover is the same workbook slot, with a different calendar label. */
export function markRollover<T extends Slot>(schedule: ProfileSchedule | null | undefined, slot: T): T & { rollover?: boolean } {
  return schedule?.rollovers?.includes(slotKey(slot.week, slot.day)) ? { ...slot, rollover: true } : slot;
}

export function positionLabel(profile: UserProfile) {
  const slot = markRollover(profile.schedule, { week: profile.currentWeek, day: profile.currentDay });
  return 'Week ' + slot.week + ' · ' + dayLabel(slot);
}

export function dayLabel(slot: { day: number; rollover?: boolean }) {
  return slot.rollover ? 'Rollover' : 'Day ' + slot.day;
}

/** All 48 workouts in program order. */
export const ALL_SLOTS: Slot[] = Array.from({ length: 12 }, (_, w) =>
  Array.from({ length: 4 }, (_, d) => ({ week: w + 1, day: d + 1 })),
).flat();

// ---- What is done: always derived from history, never from the stored pointer. ----

export type DoneStatus = 'completed' | 'partial' | 'skipped';
const RANK: Record<DoneStatus, number> = { completed: 3, partial: 2, skipped: 1 };

export interface DoneInfo { rollover?: boolean; status: DoneStatus; date: DateKey; credit: number; lift?: string }

/** Slots with a finished, partial or skipped session (demo sessions never count). The best status wins. */
export function doneSlots(history: WorkoutSession[]): Map<SlotKey, DoneInfo> {
  const done = new Map<SlotKey, DoneInfo>();
  for (const session of history) {
    if (session.workoutKind === 'custom') continue;
    if (session.isDemo) continue;
    if (session.status !== 'completed' && session.status !== 'partial' && session.status !== 'skipped') continue;
    const key = slotKey(session.week, session.day);
    const status = session.status as DoneStatus;
    const prior = done.get(key);
    if (prior && RANK[prior.status] >= RANK[status]) continue;
    done.set(key, { ...(session.rollover === true ? { rollover: true } : {}), status, date: todayKey(session.completedTime ?? session.startTime), credit: sessionCredit(session), lift: session.exercises.find(exercise => !exercise.isExtra)?.exerciseName ?? session.prescriptionSnapshot?.exercises[0]?.exerciseName });
  }
  return done;
}

export function firstUndone(done: Map<SlotKey, DoneInfo>): Slot | null {
  return ALL_SLOTS.find((slot) => !done.has(slotKey(slot.week, slot.day))) ?? null;
}

/** The program pointer after a session is counted: the first workout nobody has done yet. */
export function positionAfter(
  history: WorkoutSession[],
  session: WorkoutSession,
): Pick<UserProfile, 'currentWeek' | 'currentDay' | 'cycleCompleted'> {
  const next = firstUndone(doneSlots([...history.filter((item) => item.sessionId !== session.sessionId), session]));
  return next
    ? { currentWeek: next.week, currentDay: next.day, cycleCompleted: false }
    : { currentWeek: 12, currentDay: 4, cycleCompleted: true };
}

// ---- Where a workout sits ----

export function normalizeDays(days: number[] | undefined): number[] {
  return Array.isArray(days) && days.length === 4 ? days : DEFAULT_DAYS;
}

/**
 * Places the unfinished part of `week` starting from `today`, so nothing is "missed" before it could have
 * been done. The week lands in this calendar week; workouts whose day has already passed move to the next
 * free days, and if there are not enough days left this week, the week starts next Monday instead.
 */
export function planFromToday(week: number, history: WorkoutSession[], today: DateKey, days: number[] = DEFAULT_DAYS): ProfileSchedule {
  const done = doneSlots(history);
  const anchor = addDays(mondayOf(today), -7 * (Math.max(1, week) - 1));
  const base: ProfileSchedule = { anchor, days: [...days], moves: {} };
  const undone = [1, 2, 3, 4].filter((day) => !done.has(slotKey(week, day)));
  const rest = Array.from({ length: 7 }, (_, i) => addDays(mondayOf(today), i)).filter((date) => date >= today);
  if (rest.length < undone.length) return { ...base, anchor: addDays(anchor, 7) };
  const taken = new Set(undone.map((day) => slotDate(base, week, day)).filter((date) => date >= today));
  const moves: Record<string, string> = {};
  for (const day of undone) {
    if (slotDate(base, week, day) >= today) continue;
    const target = rest.find((date) => !taken.has(date));
    if (!target) break;
    taken.add(target);
    moves[slotKey(week, day)] = target;
  }
  return { ...base, moves };
}

/**
 * The schedule a profile gets the first time the calendar opens: its first unfinished workout's week,
 * placed from today. Created once and never re-derived from "today" afterwards.
 */
export function defaultSchedule(profile: Pick<UserProfile, 'currentWeek'>, now: number = Date.now(), history: WorkoutSession[] = []): ProfileSchedule {
  const week = history.length ? (firstUndone(doneSlots(history))?.week ?? profile.currentWeek) : profile.currentWeek;
  return planFromToday(Math.min(12, Math.max(1, week)), history, todayKey(now));
}

export function slotDate(schedule: ProfileSchedule, week: number, day: number): DateKey {
  const moved = schedule.moves[slotKey(week, day)];
  if (moved) return moved;
  return addDays(schedule.anchor, 7 * (week - 1) + (normalizeDays(schedule.days)[day - 1] ?? 0));
}

const DEFAULT_DATE = (schedule: ProfileSchedule, week: number, day: number) =>
  addDays(schedule.anchor, 7 * (week - 1) + (normalizeDays(schedule.days)[day - 1] ?? 0));

export type AgendaStatus = 'completed' | 'partial' | 'skipped' | 'missed' | 'today' | 'upcoming';

export interface AgendaItem {
  week: number;
  day: number;
  key: SlotKey;
  lift: string;
  group: 'legs' | 'upper';
  status: AgendaStatus;
  rollover?: boolean;
  /** Share of a session this counts for (partial workouts). */
  credit?: number;
  date: DateKey;
}

export interface AgendaDay {
  date: DateKey;
  weekday: string;
  dayOfMonth: number;
  isToday: boolean;
  isPast: boolean;
  items: AgendaItem[];
}

/** Day 1 (squat) and Day 3 (front squat or deadlift) are the lower-body days. */
export const groupOfDay = (day: number): 'legs' | 'upper' => (day === 1 || day === 3 ? 'legs' : 'upper');

export function liftOf(week: number, day: number, profile?: UserProfile): string {
  return getDayPrescription(week, day, profile).exercises[0]?.exerciseName ?? `Day ${day}`;
}

function itemFor(slot: Slot, date: DateKey, today: DateKey, done: Map<SlotKey, DoneInfo>, profile?: UserProfile): AgendaItem {
  const key = slotKey(slot.week, slot.day);
  const info = done.get(key);
  const status: AgendaStatus = info ? info.status : date < today ? 'missed' : date === today ? 'today' : 'upcoming';
  return { week: slot.week, day: slot.day, key, lift: info ? (info.lift ?? liftOf(slot.week, slot.day)) : liftOf(slot.week, slot.day, profile), group: groupOfDay(slot.day), status, credit: info?.credit, date };
}

/**
 * Seven rows, Monday to Sunday. Finished workouts appear on the day they were done; everything else
 * appears on its scheduled date, so history never moves when the plan does.
 */
export function weekAgenda(schedule: ProfileSchedule, history: WorkoutSession[], monday: DateKey, today: DateKey, profile?: UserProfile): AgendaDay[] {
  return rangeAgenda(schedule, history, monday, 7, today, profile);
}

/** The same rows for any run of consecutive days, starting at `start`. The weekday label follows the real weekday. */
export function rangeAgenda(schedule: ProfileSchedule, history: WorkoutSession[], start: DateKey, dayCount: number, today: DateKey, profile?: UserProfile): AgendaDay[] {
  const done = doneSlots(history);
  const days: AgendaDay[] = Array.from({ length: dayCount }, (_, i) => {
    const date = addDays(start, i);
    return { date, weekday: WEEKDAY_LABELS[(fromDateKey(date).getDay() + 6) % 7], dayOfMonth: fromDateKey(date).getDate(), isToday: date === today, isPast: date < today, items: [] };
  });
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (const slot of ALL_SLOTS) {
    const info = done.get(slotKey(slot.week, slot.day));
    const date = info ? info.date : slotDate(schedule, slot.week, slot.day);
    const row = byDate.get(date);
    if (row) {
      const item = itemFor(slot, date, today, done, profile);
      if (info?.rollover || schedule.rollovers?.includes(item.key)) item.rollover = true;
      row.items.push(item);
    }
  }
  return days;
}

// ---- Month view ----

/** The first day of the month a date falls in. */
export const monthStartOf = (key: DateKey): DateKey => `${key.slice(0, 7)}-01`;

/** The first day of the month `months` away from the month of `key`. */
export function addMonths(key: DateKey, months: number): DateKey {
  const d = fromDateKey(monthStartOf(key));
  d.setMonth(d.getMonth() + months);
  return toDateKey(d);
}

export interface MonthCell { date: DateKey; inMonth: boolean }

/** Whole Monday-to-Sunday rows (five or six) that cover the month containing `key`. */
export function monthGrid(key: DateKey): MonthCell[][] {
  const first = monthStartOf(key);
  const next = addMonths(first, 1);
  const last = addDays(next, -1);
  const rows: MonthCell[][] = [];
  for (let monday = mondayOf(first); monday <= last; monday = addDays(monday, 7)) {
    rows.push(Array.from({ length: 7 }, (_, i) => {
      const date = addDays(monday, i);
      return { date, inMonth: date >= first && date <= last };
    }));
  }
  return rows;
}

// ---- Moving workouts ----

export type MoveResult =
  | { ok: true; schedule: ProfileSchedule; swappedWith?: Slot; message: string }
  | { ok: false; reason: string };

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const weekdayName = (key: DateKey): string => WEEKDAY_NAMES[(fromDateKey(key).getDay() + 6) % 7];

function withDate(schedule: ProfileSchedule, week: number, day: number, date: DateKey): ProfileSchedule {
  const moves = { ...schedule.moves };
  if (date === DEFAULT_DATE(schedule, week, day)) delete moves[slotKey(week, day)];
  else moves[slotKey(week, day)] = date;
  return { ...schedule, moves };
}

/**
 * Moves one workout to another day in the same Monday-to-Sunday week, or swaps it with the workout already
 * there. Finished workouts are fixed, and nothing can be moved onto a day that has already passed.
 */
export function moveWorkout(
  schedule: ProfileSchedule,
  history: WorkoutSession[],
  slot: Slot,
  target: DateKey,
  today: DateKey,
): MoveResult {
  const done = doneSlots(history);
  if (done.has(slotKey(slot.week, slot.day))) return { ok: false, reason: 'That workout is already finished.' };
  const from = slotDate(schedule, slot.week, slot.day);
  if (mondayOf(from) !== mondayOf(target)) return { ok: false, reason: 'Workouts can only move within their own week.' };
  if (target < today) return { ok: false, reason: 'That day has already passed. Pick today or a later day.' };
  if (target === from) return { ok: true, schedule, message: `Kept on ${weekdayName(target)}.` };

  const occupant = ALL_SLOTS.find((other) =>
    !(other.week === slot.week && other.day === slot.day)
    && !done.has(slotKey(other.week, other.day))
    && slotDate(schedule, other.week, other.day) === target);
  const label = dayLabel(markRollover(schedule, slot));
  if (!occupant) {
    return { ok: true, schedule: withDate(schedule, slot.week, slot.day, target), message: `Moved ${label} to ${weekdayName(target)}.` };
  }
  if (from < today) {
    return { ok: false, reason: `Swapping would put Day ${occupant.day} on a day that has passed. Pick a free day instead.` };
  }
  const swapped = withDate(withDate(schedule, slot.week, slot.day, target), occupant.week, occupant.day, from);
  return { ok: true, schedule: swapped, swappedWith: occupant, message: `Swapped ${label} with ${dayLabel(markRollover(schedule, occupant))}.` };
}

/** The unfinished workouts whose date is before the start of this calendar week. */
export function weeksBehind(schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey): number {
  const next = firstUndone(doneSlots(history));
  if (!next) return 0;
  const gap = (fromDateKey(mondayOf(today)).getTime() - fromDateKey(mondayOf(slotDate(schedule, next.week, next.day))).getTime()) / (7 * 86_400_000);
  return Math.max(0, Math.round(gap));
}

function weekDay(date: string) {
  return (fromDateKey(date).getDay() + 6) % 7;
}

/**
 * Fill training weekdays in order, even when the next program day is midweek.
 * A chosen start pins only the first workout. History is for the active cycle,
 * with other cycles supplied separately to avoid booking an occupied date.
 */
export function catchUp(
  schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey,
  date: DateKey | null = null, allHistory = history,
): ProfileSchedule {
  const done = doneSlots(history);
  const pending = ALL_SLOTS.filter(s => !done.has(slotKey(s.week, s.day)));
  if (!pending.length) return schedule;
  if (!isValidSchedule(schedule)) throw new Error('Reopen the app to load a valid training calendar.');
  // A duplicated slot can have more than one recorded date. Avoid them all, including earlier cycles.
  const occupied = new Set(allHistory.filter(s => !s.isDemo
    && s.workoutKind !== 'custom' && (s.status === 'completed' || s.status === 'partial'))
    .map(s => todayKey(s.completedTime ?? s.startTime)));
  if (!isDateKey(today) || (date !== null && (!isDateKey(date) || date < today))) {
    throw new Error('Choose today or a valid future date.');
  }
  if (date !== null && occupied.has(date)) throw new Error('A workout was already logged on that date. Choose another date.');
  const targets = new Map<string, string>();
  const weekCount = new Map<string, number>();
  const count = (day: string) => weekCount.get(mondayOf(day)) ?? 0;
  const reserve = (day: string) => weekCount.set(mondayOf(day), count(day) + 1);
  for (const info of done.values()) if (info.status !== 'skipped') reserve(info.date);

  let cursor = date ?? today;
  for (const slot of pending) {
    const key = slotKey(slot.week, slot.day);
    if (slot !== pending[0] || date === null) {
      // Continue straight through partially completed program weeks. For
      // example, W5 D4 on Monday can be followed by W6 D3 on Tuesday.
      while (true) {
        if (!isDateKey(cursor)) throw new Error('Choose a date within the supported calendar range.');
        if (schedule.days.includes(weekDay(cursor)) && !occupied.has(cursor) && count(cursor) < 4) break;
        cursor = addDays(cursor, 1);
      }

      // A manually chosen start can keep a one-off move to an adjacent
      // rest day, but never let an old override skip another training day.
      const moved = schedule.moves[key];
      if (date !== null && moved && moved > cursor && mondayOf(moved) === mondayOf(cursor)
        && !occupied.has(moved) && !schedule.days.some(day => day > weekDay(cursor) && day <= weekDay(moved))) {
        cursor = moved;
      }
    }
    targets.set(key, cursor);
    reserve(cursor);
    cursor = addDays(cursor, 1);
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
  return shifted;
}

/** Change which weekdays Day 1 to Day 4 use. Dragged workouts keep the dates they were dragged to. */
export function withTrainingDays(schedule: ProfileSchedule, days: number[]): ProfileSchedule {
  return { ...schedule, days: days.slice(0, 4) };
}

const STATUS_CODE: Record<AgendaStatus, string> = { completed: 'c', partial: 'p', skipped: 's', missed: 'm', today: 't', upcoming: 'u' };

/**
 * This week as seven short codes, Monday first, for sharing with a partner: each workout is its day number
 * plus a status letter (c completed, p partial, s skipped, m missed, t today, u upcoming), '' for a rest day.
 */
export function weekCodes(schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey): string[] {
  return sharedWeek(schedule, history, today).weekCodes;
}

/** Keep the seven legacy codes readable by older phones. Mark the extra day separately. */
export function sharedWeek(schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey) {
  const days = weekAgenda(schedule, history, mondayOf(today), today);
  const rolloverIndex = days.findIndex(day => day.items.some(item => item.rollover));
  const weekCodes = days.map(day => day.items.map(item => `${item.day}${STATUS_CODE[item.status]}`).join(''));
  return { weekCodes, ...(rolloverIndex >= 0 ? { rolloverIndex } : {}) };
}

export const isWeekCode = (value: unknown): value is string => typeof value === 'string' && /^(?:[1-4][cpsmtu]){0,8}$/.test(value);

export type NextReason = 'today' | 'upcoming' | 'missed';
export interface NextWorkout extends Slot { rollover?: boolean; date: DateKey; reason: NextReason }

/** Today's unfinished workout, else the next one coming up, else the earliest missed one. */
export function nextWorkout(schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey): NextWorkout | null {
  const done = doneSlots(history);
  const pending = ALL_SLOTS
    .filter((slot) => !done.has(slotKey(slot.week, slot.day)))
    .map((slot) => ({ ...markRollover(schedule, slot), date: slotDate(schedule, slot.week, slot.day) }));
  if (!pending.length) return null;
  const byDate = (a: { date: DateKey }, b: { date: DateKey }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const todays = pending.filter((slot) => slot.date === today).sort(byDate)[0];
  if (todays) return { ...todays, reason: 'today' };
  const upcoming = pending.filter((slot) => slot.date > today).sort(byDate)[0];
  if (upcoming) return { ...upcoming, reason: 'upcoming' };
  const missed = [...pending].sort(byDate)[0];
  return { ...missed, reason: 'missed' };
}

export function missedCount(schedule: ProfileSchedule, history: WorkoutSession[], today: DateKey): number {
  const done = doneSlots(history);
  return ALL_SLOTS.filter((slot) => !done.has(slotKey(slot.week, slot.day)) && slotDate(schedule, slot.week, slot.day) < today).length;
}

export function isValidSchedule(value: unknown): value is ProfileSchedule {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { anchor, days, moves, autoRollover, rollovers } = value as Record<string, unknown>;
  if (autoRollover !== undefined && typeof autoRollover !== 'boolean') return false;
  if (rollovers !== undefined && (!Array.isArray(rollovers) || rollovers.length > 48 ||
    new Set(rollovers).size !== rollovers.length ||
    !rollovers.every(key => typeof key === 'string' && /^W([1-9]|1[0-2])D[1-4]$/.test(key)))) return false;
  if (!isDateKey(anchor) || fromDateKey(anchor).getDay() !== 1) return false;
  if (!Array.isArray(days) || days.length !== 4) return false;
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(days).size !== 4) return false;
  if (typeof moves !== 'object' || moves === null || Array.isArray(moves)) return false;
  return Object.entries(moves as Record<string, unknown>).every(([key, date]) => parseSlotKey(key) !== null && isDateKey(date));
}
