import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSession, profile } from './helpers';
import { buildNextCycleProfile } from '../src/engine/cycles';
import { parseSnapshot, snapshotFromHistory } from '../src/engine/leaderboard';
import { realignCalendar, rollMissed, rollOne } from '../src/engine/rollover';
import {
  ALL_SLOTS, dayLabel, fromDateKey, isValidSchedule, markRollover, nextWorkout, slotDate, weekAgenda,
} from '../src/engine/schedule';
import { parseActivitySummary, workoutActivity } from '../src/engine/activity';
import { BACKUP_APP, SCHEMA_VERSION } from '../src/storage/schema';
import { validateBackup } from '../src/storage/db';
import type { ProfileSchedule, WorkoutSession } from '../src/types';

const monday = '2026-12-28';
const calendar = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
const plan: ProfileSchedule = { days: [0, 1, 3, 4], moves: {}, anchor: '2026-12-21', autoRollover: true };
const user = profile({ schedule: plan });
const noon = (date: string) => fromDateKey(date).getTime();
const history = ['2026-12-21', '2026-12-22', '2026-12-24'].map((date, i) => completeSession(user, 1, i + 1, noon(date)));
const items = (schedule: ProfileSchedule, sessions = history, week = monday) =>
  weekAgenda(schedule, sessions, week, week).flatMap(day => day.items);
const regular = (schedule: ProfileSchedule, week = 2) => [1, 2, 3, 4].map(d => slotDate(schedule, week, d));

test('all 35 training day combinations, in both directions, keep all four regular days plus the missed press', () => {
  let cases = 0;
  for (let mask = 0; mask < 128; mask++) {
    const selected = calendar.map((_, i) => i).filter(i => mask & (1 << i));
    if (selected.length !== 4) continue;
    for (const days of [selected, [...selected].reverse()]) {
      const original = { ...plan, days };
      const expected = days.map(i => calendar[i]);
      for (const schedule of [realignCalendar(original, history, monday), rollMissed(original, history, monday)]) {
        assert.equal(isValidSchedule(schedule), true);
        assert.deepEqual(regular(schedule), expected);
        assert.equal(slotDate(schedule, 1, 4), calendar.find(date => !expected.includes(date)));
        const week = items(schedule);
        assert.equal(week.length, 5);
        assert.equal(week.filter(i => i.group === 'legs').length, 2);
        assert.deepEqual(week.filter(i => i.rollover).map(i => [i.lift, dayLabel(i)]), [['Military Press', 'Rollover']]);
        assert.equal(new Set(ALL_SLOTS.slice(3).map(slot => slotDate(schedule, slot.week, slot.day))).size, 45);
        assert.deepEqual(realignCalendar(schedule, history, monday), schedule);
        assert.deepEqual(rollMissed(schedule, history, monday), schedule);
      }
      cases++;
    }
  }
  assert.equal(cases, 70);
});

test('Monday carries misses in date order, one per week, without editing or duplicating the original plan', () => {
  const logged = history.slice(0, 2);
  const before = structuredClone({ plan, logged });
  assert.equal(rollMissed(plan, logged, '2026-12-27'), plan);
  const updated = rollMissed(plan, logged, monday);
  assert.deepEqual(updated.rollovers, ['W1D3', 'W1D4']);
  assert.deepEqual(updated.moves, { W1D3: '2026-12-30', W1D4: '2027-01-06' });
  assert.deepEqual(regular(updated), regular(plan));
  assert.deepEqual(regular(updated, 3), regular(plan, 3));
  assert.deepEqual({ plan, logged }, before);
  const later = rollMissed(plan, logged, '2026-12-31');
  assert.equal(slotDate(later, 1, 3), '2027-01-02');
  const off = { ...plan, autoRollover: false };
  assert.equal(rollMissed(off, logged, monday), off);
  assert.equal(rollMissed({ ...plan, autoRollover: undefined }, logged, monday).rollovers, undefined);
});

test('manual rollover respects existing moves and history, even with automatic rollover off', () => {
  const off = { ...plan, moves: { W2D2: calendar[2] }, autoRollover: false };
  const priorCycle = completeSession(profile({ cycleId: 'old' }), 1, 4, noon(calendar[5]));
  const slot = { week: 1, day: 4 };
  assert.equal(rollOne(off, history, '2026-12-25', slot), null);
  assert.equal(rollOne(off, history, monday, { week: 1, day: 3 }), null);
  const manual = rollOne(off, history, '2026-12-26', slot, [...history, priorCycle])!;
  assert.equal(slotDate(manual, 1, 4), calendar[6]);
  assert.deepEqual(regular(manual), regular(off));
  assert.equal(manual.autoRollover, false);
  assert.equal(rollOne(manual, history, monday, slot), null);
  assert.deepEqual(realignCalendar(manual, history, monday, monday).rollovers, undefined);
});

test('finishing an extra preserves both regular leg days and never books a second extra that week', () => {
  const missed = history.slice(0, 2);
  const carried = rollMissed(plan, missed, monday);
  const completed = markRollover(carried, completeSession(user, 1, 3, noon(calendar[2])));
  const logged = [...missed, ...[1, 2].map(d => completeSession(user, 2, d, noon(calendar[d - 1]))), completed];
  const after = rollMissed(plan, logged, calendar[2]);
  assert.equal(slotDate(after, 1, 4), '2027-01-06');
  const rebuilt = realignCalendar(after, logged, calendar[2]);
  assert.deepEqual(items(rebuilt, logged).map(i => i.key), ['W2D1','W2D2','W1D3','W2D3','W2D4']);
  assert.deepEqual(items(rebuilt, logged).filter(i => i.rollover).map(i => i.status), ['completed']);
  assert.equal(slotDate(rebuilt, 1, 4), '2027-01-06');
  assert.deepEqual(nextWorkout(rebuilt, logged, calendar[2]), { week: 2, day: 3, date: calendar[3], reason: 'upcoming' });
  const activity = parseActivitySummary(workoutActivity(completed, logged)?.summary);
  assert.ok(activity?.kind === 'workout' && activity.rollover && activity.day === 3);
});

test('partials and intentional skips stay retired, demo and custom workouts do not consume a workbook slot', () => {
  const fake = completeSession(user, 1, 4, noon(calendar[2]));
  const logged: WorkoutSession[] = [history[0], { ...history[1], isPartial: true, status: 'partial' },
    { ...history[2], isSkipped: true, status: 'skipped' }, { ...fake, isDemo: true }, { ...fake, workoutKind: 'custom' }];
  const result = rollMissed(plan, logged, monday);
  assert.deepEqual(result.rollovers, ['W1D4']);
  assert.equal(slotDate(result, 1, 4), calendar[2]);
  const next = buildNextCycleProfile({ ...user, schedule: result }, logged, {
    trainingMaxes: user.trainingMaxes, trainingDays: plan.days, startDate: monday, keepSwaps: true, now: noon(monday),
  });
  assert.deepEqual(next.schedule, { anchor: monday, moves: {}, days: plan.days, autoRollover: true });
});

test('sharing respects consent, identifies the rollover separately and keeps older partner week codes readable', () => {
  const now = noon(calendar[2]);
  const snapshot = snapshotFromHistory(user, history, now, 'own', {});
  const wire = parseSnapshot(JSON.parse(JSON.stringify(snapshot)))!;
  assert.deepEqual(wire.weekCodes, ['1m','2m','4t','3u','4u','','']);
  assert.equal(wire.rolloverIndex, 2);
  assert.equal(wire.today?.rollover, true);
  assert.equal(wire.today?.lift, 'Military Press');
  assert.equal(parseSnapshot({ ...snapshot, rolloverIndex: 7 })?.rolloverIndex, undefined);
  const off = snapshotFromHistory({ ...user, shareLive: false }, history, now, 'own', {});
  assert.equal(off.rolloverIndex, undefined);
  assert.equal(off.today, undefined);
  assert.equal(off.weekCodes, undefined);
});

test('format 9 and 10 backups retain calendar and workout data and reject invalid rollover fields', () => {
  const legacy = { anchor: plan.anchor, days: plan.days, moves: {} };
  const backup = { app: BACKUP_APP, version: 9, profiles: [profile({ schedule: legacy })],
    sessions: history, activeSessions: [], runs: [], timestamp: noon(monday) };
  const migrated = validateBackup(backup);
  assert.ok(migrated.ok);
  assert.deepEqual(migrated.data.profiles[0].schedule, legacy);
  const schedule = realignCalendar(legacy, history, monday);
  const session = markRollover(schedule, completeSession(user, 1, 4, noon(calendar[2])));
  const updated = { ...backup, version: SCHEMA_VERSION, profiles: [profile({ schedule })], sessions: [...history, session] };
  const restored = validateBackup(JSON.parse(JSON.stringify(updated)));
  assert.ok(restored.ok);
  assert.deepEqual(restored.data.profiles[0].schedule, schedule);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.data.sessions)), JSON.parse(JSON.stringify(updated.sessions)));
  for (const bad of [{ autoRollover: 1 }, { rollovers: ['W13D4'] }, { rollovers: ['W1D4','W1D4'] }, { rollovers: 'W1D4' }]) {
    assert.equal(validateBackup({ ...updated, profiles: [profile({ schedule: { ...schedule, ...bad } as ProfileSchedule })] }).ok, false);
  }
  assert.equal(validateBackup({ ...updated, sessions: [{ ...session, rollover: 'true' }] }).ok, false);
});
