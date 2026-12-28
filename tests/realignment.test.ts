import assert from 'node:assert/strict';
import test from 'node:test';
import { profile, completeSession } from './helpers';
import { applyPosition, planRealignment, positionOf } from '../src/engine/realignment';
import { ALL_SLOTS, addDays, doneSlots, fromDateKey, isValidSchedule, nextWorkout, slotDate, weekAgenda } from '../src/engine/schedule';
import { snapshotFromHistory } from '../src/engine/leaderboard';
import { historyForCycle } from '../src/engine/cycles';

const raw = (anchor = '2026-12-14', days = [0, 1, 3, 4]) => ({ anchor, days, moves: {} as Record<string, string> });
const monday = '2026-11-30';

test('one week ahead, several weeks ahead, behind and correctly scheduled preserve exact requested date and weekdays', () => {
  for (const anchor of ['2026-12-07', '2027-01-11', '2026-10-05', monday]) {
    for (const days of [[0, 1, 3, 4], [0, 2, 4, 6], [3, 0, 2, 5]]) {
      for (let offset = 0; offset < 7; offset++) {
        const selected = addDays(monday, offset);
        const p = profile({ schedule: raw(anchor, days) });
        const result = planRealignment(p, [], selected, monday);
        const { schedule } = result.position;
        assert.equal(isValidSchedule(schedule), true);
        assert.deepEqual(schedule.days, days);
        assert.equal(slotDate(schedule, 1, 1), selected);
        const dates = ALL_SLOTS.map(s => slotDate(schedule, s.week, s.day));
        assert.equal(new Set(dates).size, 48);
        assert.deepEqual(dates, [...dates].sort());
        assert.ok(dates.slice(1).every(date => days.includes((fromDateKey(date).getDay() + 6) % 7)));
        if (anchor === monday && !offset && days[0] === 0) assert.deepEqual(result.position, positionOf(p));
      }
    }
  }
});

test('current-cycle records override a stale pointer, with partial, skipped and out-of-order slots protected', () => {
  const p = profile({ currentWeek: 10, currentDay: 4, cycleId: 'c2', cycleCompleted: true, schedule: raw() });
  const ts = fromDateKey('2026-11-15').getTime();
  const history = [
    completeSession(p, 1, 1, ts), { ...completeSession(p, 1, 2, ts + 1), status: 'partial' as const, isPartial: true },
    { ...completeSession(p, 1, 3, ts + 2), status: 'skipped' as const, isSkipped: true },
    completeSession(p, 12, 4, ts + 3), completeSession(profile(), 1, 4, ts + 4),
    { ...completeSession(p, 1, 4, ts + 5), isDemo: true },
    { ...completeSession(p, 1, 4, ts + 6), workoutKind: 'custom' as const },
  ];
  const before = structuredClone({ p, history });
  const date = '2026-12-06';
  const result = planRealignment(p, history, date, date);
  assert.deepEqual(result.next, { week: 1, day: 4 });
  assert.deepEqual(result.recorded, { completed: 2, partial: 1, skipped: 1 });
  assert.equal(result.remaining, 44);
  assert.equal(result.position.cycleCompleted, false);
  const updated = applyPosition(p, result.position);
  const cycle = historyForCycle(history, 'c2');
  assert.deepEqual(nextWorkout(result.position.schedule, cycle, date), { ...result.next, reason: 'today', date });
  const live = snapshotFromHistory(updated, history, fromDateKey(date).getTime(), 'fake', {});
  assert.equal(live.currentWeek, 1);
  assert.equal(live.currentDay, 4);
  assert.equal(live.today?.day, 4);
  assert.equal(live.weekCodes?.[6], '4t');
  assert.equal(weekAgenda(result.position.schedule, cycle, '2026-11-09', date)[6].items.length, 4);
  assert.deepEqual({ p, history }, before);
  assert.deepEqual(applyPosition(updated, positionOf(p)), p);
});

test('the week 6 transition and the last open slot never create a new cycle', () => {
  const p = profile({ schedule: raw(), currentWeek: 6, currentDay: 4 });
  const row = completeSession(p);
  const markers = ALL_SLOTS.map(({ week, day }) => ({ ...row, week, day, sessionId: week + '-' + day }));
  const before = planRealignment(p, markers.slice(0, 23), monday, monday);
  assert.deepEqual(before.next, { week: 6, day: 4 });
  const after = planRealignment(p, markers.slice(0, 24), monday, monday);
  assert.deepEqual(after.next, { week: 7, day: 1 });
  assert.equal(after.remaining, 24);
  assert.equal(planRealignment(p, markers.slice(0, 47), monday, monday).remaining, 1);
  assert.throws(() => planRealignment(p, markers, monday, monday), /48 workouts/);
});

test('future moves survive where compatible, conflicting moves and occupied dates cannot double-book', () => {
  const p = profile({ schedule: { ...raw(), moves: { W1D2: '2026-12-02', W1D3: '2026-12-02', W1D4: '2026-11-20' } } });
  const slot = completeSession(p, 4, 2, fromDateKey('2026-12-03').getTime());
  const history = [slot];
  const planned = planRealignment(p, history, monday, monday).position.schedule;
  assert.equal(slotDate(planned, 1, 2), '2026-12-02');
  assert.ok(slotDate(planned, 1, 3) > '2026-12-03');
  assert.ok(slotDate(planned, 1, 4) > slotDate(planned, 1, 3));
  assert.equal(doneSlots(history).get('W4D2')?.date, '2026-12-03');
  assert.throws(() => planRealignment(p, history, '2026-12-03', monday), /already logged/);
  for (const invalid of ['2026-11-29', '2026-12-32', '']) assert.throws(() => planRealignment(p, [], invalid, monday), /valid future/);
});

test('local dates across spring, fall, month and year boundaries stay exact', () => {
  const p = profile({ schedule: raw() });
  for (const date of ['2026-03-08', '2026-11-01', '2026-12-31', '2028-02-29']) {
    const schedule = planRealignment(p, [], date, date).position.schedule;
    assert.equal(slotDate(schedule, 1, 1), date);
    assert.ok(slotDate(schedule, 1, 2) > date);
  }
});
