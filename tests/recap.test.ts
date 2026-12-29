import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProfileSchedule, WorkoutSession } from '../src/types';
import { computeTotalVolume } from '../src/engine/achievements';
import { recapProgression, weeklyCompletion } from '../src/engine/recap';
import { fromDateKey, weekAgenda } from '../src/engine/schedule';
import { fmtCount, sessionCredit } from '../src/engine/sessionValidity';
import { completeSession, profile } from './helpers';

const monday = '2026-12-28';
const noon = fromDateKey(monday).getTime();
const plan: ProfileSchedule = { anchor: '2026-12-21', days: [0, 1, 3, 4], moves: {} };
const rollover = { ...plan, moves: { W1D4: monday }, rollovers: ['W1D4'] };
const regular = { regular: 4, regularDone: 0, rollovers: 0, rolloversDone: 0 };

function count(schedule: ProfileSchedule, history: WorkoutSession[] = [], start = monday) {
  return weeklyCompletion(weekAgenda(schedule, history, start, start).flatMap(day => day.items));
}

test('weekly ring counts calendar slots, including two on one day and a completed rollover after realignment', () => {
  assert.deepEqual(count(plan), regular);
  assert.deepEqual(count(rollover), { ...regular, rollovers: 1 });
  const extra = { ...completeSession(profile(), 1, 4, noon), rollover: true };
  const current = completeSession(profile(), 2, 1, noon + 1000);
  const expected = { regular: 4, regularDone: 1, rollovers: 1, rolloversDone: 1 };
  assert.deepEqual(count(rollover, [extra, current, current]), expected);
  assert.deepEqual(count(plan, [extra, current]), expected);
  assert.deepEqual(count(plan, [extra, current], '2027-01-04'), regular);
  assert.deepEqual(count(plan, [], '2027-07-05'), { ...regular, regular: 0 });
});

test('weekly ring keeps partial goal credit separate and excludes demo, skipped and custom completions', () => {
  const partial: WorkoutSession = { ...completeSession(profile(), 2, 1, noon), status: 'partial', isPartial: true };
  partial.exercises.at(-1)!.sets.forEach(set => { set.completed = false; });
  const before = sessionCredit(partial);
  assert.ok(before > 0 && before < 1);
  assert.deepEqual(count(rollover, [
    partial,
    { ...completeSession(profile(), 2, 2, noon), isSkipped: true, status: 'skipped' },
    { ...completeSession(profile(), 2, 3, noon), isDemo: true },
    { ...completeSession(profile(), 2, 4, noon), workoutKind: 'custom' },
  ]), { ...regular, rollovers: 1 });
  assert.equal(sessionCredit(partial), before);
});

test('session labels preserve approved rounding but never claim a near miss reached the goal', () => {
  assert.equal(fmtCount(2.8125), '2.8');
  assert.equal(fmtCount(4), '4');
  assert.equal(fmtCount(4 - 1e-12), '4');
  assert.equal(fmtCount(31 / 32), '0.97');
  assert.equal(fmtCount(3 + 31 / 32), '3.97');
  assert.equal(fmtCount(1 / 32), '0.03');
  assert.equal(fmtCount(3.999), '<4');
  assert.equal(fmtCount(4.001), '>4');
  assert.equal(fmtCount(0.001), '<0.01');
});

test('volume comparison orders distinct earlier matches, including rollovers and previous cycles', () => {
  const current = completeSession(profile(), 2, 1, noon);
  const prior = Array.from({ length: 7 }, (_, i) => {
    const session = completeSession(profile(), 1, 1, 1000 + i * 100);
    session.exercises[0].sets[0].load = 20 + i;
    session.cycleId = 'previous';
    return session;
  });
  prior[6].rollover = true;
  prior[6].exercises.reverse();
  const history = [...prior, prior[5], current].reverse();
  const original = structuredClone(history);
  assert.deepEqual(recapProgression(current, history), {
    previousAt: prior[6].completedTime,
    volumes: [...prior.slice(2), current].map(computeTotalVolume),
  });
  assert.deepEqual(history, original);
});

test('volumes use the current unit, convert before rounding, include only recorded work and allow zero', () => {
  const current = completeSession(profile(), 2, 1, noon);
  const prior = completeSession(profile({ unit: 'kg' }), 1, 1);
  for (const session of [prior, current]) {
    const first = session.exercises[0];
    session.exercises = [{ ...first, sets: first.sets.slice(0, 3) }];
    session.exercises[0].sets.forEach((set, index) => {
      set.completed = index < 2;
      set.actualReps = 1;
      set.load = index === 2 ? 500 : session === prior ? 1.25 : 0;
    });
  }
  assert.deepEqual(recapProgression(current, [prior])?.volumes, [6, 0]);
  current.settingsSnapshot.unit = 'kg';
  assert.deepEqual(recapProgression(current, [prior])?.volumes, [3, 0]);
});

test('recap declines mismatched profiles, workout kinds, days, exercise lineups, notations and unfinished sessions', () => {
  const current = completeSession(profile(), 2, 1, noon);
  const old = completeSession(profile(), 1, 1);
  const swapped = structuredClone(old);
  swapped.exercises[0].exerciseId = 'hip-thrust';
  const reloaded = structuredClone(old);
  reloaded.exercises[0].loadNotation = 'added_bodyweight';
  const partial: WorkoutSession = { ...old, status: 'partial', isPartial: true };
  assert.equal(recapProgression(current, [
    current, { ...old, sessionId: current.sessionId }, { ...old, profileId: 'other' },
    { ...old, completedTime: noon + 5000 }, { ...old, completedTime: current.completedTime },
    { ...old, day: 2 }, { ...old, workoutKind: 'custom' },
    { ...old, isDemo: true }, { ...old, isEditingCompleted: true }, partial, swapped, reloaded,
    { ...old, exercises: [...old.exercises, { ...old.exercises[1], isExtra: true }] },
  ]), undefined);
  assert.equal(recapProgression({ ...current, isPartial: true }, [old]), undefined);
  assert.equal(recapProgression({ ...current, isEditingCompleted: true }, [old]), undefined);
  assert.equal(recapProgression(current, []), undefined);
});

test('custom recaps require a matching template and logged movements', () => {
  const current: WorkoutSession = { ...completeSession(profile(), 2, 1, noon), workoutKind: 'custom', customTemplateId: 'a' };
  const previous: WorkoutSession = { ...completeSession(profile(), 1, 1), workoutKind: 'custom', customTemplateId: 'a' };
  assert.equal(recapProgression(current, [previous])?.previousAt, previous.completedTime);
  assert.equal(recapProgression(current, [{ ...previous, customTemplateId: 'b' }]), undefined);
  assert.equal(recapProgression({ ...current, customTemplateId: undefined }, [previous]), undefined);
  assert.equal(recapProgression(current, [{ ...previous, exercises: previous.exercises.slice(1) }]), undefined);
});
