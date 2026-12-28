import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSession, profile } from './helpers';
import { applyPosition, planRealignment, positionOf } from '../src/engine/realignment';
import {
  ALL_SLOTS, fromDateKey, isValidSchedule, missedCount, nextWorkout, slotDate, weekAgenda,
} from '../src/engine/schedule';
import { realignCalendar } from '../src/engine/rollover';
import { makeSkippedSession } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';

const monday = '2026-12-28';
const noon = (key: string) => fromDateKey(key).getTime();
const standard = { anchor: monday, days: [0, 1, 3, 4], moves: {} };

test('December 28 fills the W5D4 gap and leaves the two early W6 workouts in history', () => {
  const user = profile({
    cycleId: 'c2', currentWeek: 6, currentDay: 3, colorTheme: 'rose',
    variationTrainingMaxes: { 'front-squat:1': 170 },
    schedule: { ...standard, anchor: '2026-11-16', moves: {
      W5D4: '2027-01-04', W6D3: '2027-01-15', W10D3: '2027-08-10',
    } },
  });
  const history = ALL_SLOTS.slice(0, 19).map(({ week, day }) =>
    completeSession(user, week, day, noon(slotDate({ ...standard, anchor: '2026-11-16' }, week, day))));
  history.push(completeSession(user, 6, 1, noon('2026-12-21')), completeSession(user, 6, 2, noon('2026-12-22')));
  history[0].note = 'Synthetic note';
  const before = structuredClone({ user, history });
  const plan = planRealignment(user, history, null, monday);
  const { schedule } = plan.position;
  assert.deepEqual(plan.next, { week: 5, day: 4 });
  assert.deepEqual(realignCalendar(user.schedule!, history, monday), schedule, 'Program and Settings fill the same days');
  assert.deepEqual(plan.recorded, { completed: 21, partial: 0, skipped: 0 });
  assert.equal(plan.remaining, 27);
  assert.deepEqual(nextWorkout(schedule, history, monday), { week: 7, day: 1, date: monday, reason: 'today' });
  assert.equal(missedCount(schedule, history, monday), 0);
  assert.deepEqual(weekAgenda(schedule, history, monday, monday).flatMap(day => day.items.map(i => [i.key, day.date])), [
    ['W7D1', monday], ['W7D2', '2026-12-29'], ['W5D4', '2026-12-30'], ['W6D3', '2026-12-31'], ['W6D4', '2027-01-01'],
  ]);
  assert.deepEqual(weekAgenda(schedule, history, '2026-12-21', monday).flatMap(day => day.items.map(i => [i.key, day.date])), [
    ['W6D1', '2026-12-21'], ['W6D2', '2026-12-22'],
  ]);
  assert.equal(slotDate(schedule, 12, 4), '2027-02-12');
  const updated = applyPosition(user, plan.position);
  assert.deepEqual(updated, { ...user, currentWeek: 5, currentDay: 4, schedule });
  assert.deepEqual(applyPosition(updated, positionOf(user)), before.user);
  assert.deepEqual({ user, history }, before);
  const repeated = planRealignment(updated, history, null, monday);
  assert.deepEqual(repeated.changes, []);
  assert.deepEqual(repeated.position, positionOf(updated));
});

test('starting at W1D4 continues directly into W2 that same calendar week', () => {
  const user = profile({ schedule: { ...standard, anchor: '2026-12-21' } });
  const history = ['2026-12-21', '2026-12-22', '2026-12-24'].map((date, i) => completeSession(user, 1, i + 1, noon(date)));
  const plan = planRealignment(user, history, null, monday);
  assert.deepEqual(plan.next, { week: 1, day: 4 });
  assert.deepEqual(ALL_SLOTS.slice(3, 8).map(s => slotDate(plan.position.schedule, s.week, s.day)),
    ['2026-12-30', monday, '2026-12-29', '2026-12-31', '2027-01-01']);
});

test('off-day completions and partials use weekly capacity while skips only retire the program slot', () => {
  const user = profile({ schedule: { ...standard, days: [2, 3, 4, 6] } });
  const partial = completeSession(user, 1, 2, noon('2026-12-29'));
  partial.status = 'partial';
  partial.isPartial = true;
  partial.exercises[0].sets[0].completed = false;
  const history = [
    completeSession(user, 1, 1, noon(monday)), partial,
    makeSkippedSession(user, getDayPrescription(1, 3, user), noon('2026-12-29')),
  ];
  const plan = planRealignment(user, history, null, '2026-12-30');
  assert.deepEqual(plan.recorded, { completed: 1, partial: 1, skipped: 1 });
  assert.deepEqual(ALL_SLOTS.slice(3, 7).map(s => slotDate(plan.position.schedule, s.week, s.day)),
    ['2026-12-30', '2026-12-31', '2027-01-06', '2027-01-07']);
  history.push(completeSession(user, 1, 4, noon('2026-12-30')), completeSession(user, 2, 1, noon('2026-12-31')));
  const fullWeek = planRealignment(user, history, null, '2027-01-01');
  assert.equal(slotDate(fullWeek.position.schedule, 2, 2), '2027-01-06');
});

test('occupied training days are protected and unrelated history cannot move the next workout', () => {
  const user = profile({ schedule: standard, cycleId: 'c2' });
  const today = noon(monday);
  const next = completeSession(user, 1, 1, noon('2026-12-29'));
  const history = [
    completeSession(user, 7, 2, today),
    { ...next, profileId: 'other' }, { ...next, workoutKind: 'custom' as const }, { ...next, isDemo: true },
    completeSession(profile(), 1, 1, noon('2026-11-01')),
  ];
  const plan = planRealignment(user, history, null, monday);
  assert.deepEqual(plan.next, { week: 1, day: 1 });
  assert.equal(plan.remaining, 47);
  assert.equal(slotDate(plan.position.schedule, 1, 1), '2026-12-29');
});

test('with automatic rollover off, all 35 weekday combinations use the next available dates from every weekday, including unsorted settings', () => {
  const sample = completeSession();
  const records = ALL_SLOTS.map(({ week, day }, i) => ({
    ...sample, week, day, sessionId: 'prior-' + i, completedTime: new Date(2026, 5, i + 1, 12).getTime(),
  }));
  // Independent UTC date labels avoid using the app's local weekday and date arithmetic as the reference.
  const calendar = Array.from({ length: 100 }, (_, i) => new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10));
  let cases = 0;
  for (let mask = 0; mask < 128; mask++) {
    const preferred = [0, 1, 2, 3, 4, 5, 6].filter(day => mask & (1 << day));
    if (preferred.length !== 4) continue;
    for (let start = 0; start < 7; start++) {
      const count = cases++ % 48;
      const days = start % 2 ? [...preferred].reverse() : [...preferred];
      const user = profile({ schedule: { anchor: '2026-07-06', autoRollover: false, days, moves: { W12D4: '2030-01-01' } } });
      const plan = planRealignment(user, records.slice(0, count), null, calendar[start]);
      const { schedule } = plan.position;
      const expected = calendar.filter((_, i) => i >= start && preferred.includes(i % 7)).slice(0, 48 - count);
      assert.ok(isValidSchedule(schedule));
      assert.deepEqual(plan.next, ALL_SLOTS[count]);
      assert.equal(plan.position.currentWeek, plan.next.week);
      assert.equal(plan.position.currentDay, plan.next.day);
      assert.deepEqual(ALL_SLOTS.slice(count).map(s => slotDate(schedule, s.week, s.day)), expected,
        'Training days ' + days + ', start ' + calendar[start] + ', completed ' + count);
    }
  }
  assert.equal(cases, 245);
});

test('training stays on the same local dates across both DST boundaries and leap day', () => {
  const user = profile({ schedule: { ...standard, days: [0, 1, 5, 6] } });
  for (const dates of [
    ['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'],
    ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'],
    ['2028-02-26', '2028-02-27', '2028-02-28', '2028-02-29'],
  ]) {
    const plan = planRealignment(user, [], null, dates[0]);
    assert.deepEqual(dates.map((_, i) => slotDate(plan.position.schedule, 1, i + 1)), dates);
  }
});

test('automatic repair is a no-op for a current calendar and never opens another cycle', () => {
  const user = profile({ schedule: { ...standard, autoRollover: true } });
  const aligned = planRealignment(user, [], null, monday);
  assert.deepEqual(aligned.position, positionOf(user));
  assert.deepEqual(aligned.changes, []);
  const sample = completeSession(user);
  const history = ALL_SLOTS.map((slot, i) => ({ ...sample, ...slot, sessionId: 'done-' + i }));
  const last = planRealignment(user, history.slice(0, 47), null, monday);
  assert.deepEqual(last.next, { week: 12, day: 4 });
  assert.equal(last.remaining, 1);
  assert.equal(slotDate(last.position.schedule, 12, 4), monday);
  assert.throws(() => planRealignment(user, history, null, monday), /48 workouts/);
});
