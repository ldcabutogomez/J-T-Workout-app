import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProgressTab } from '../src/components/ProgressTab';
import { evaluateBadges } from '../src/engine/achievements';
import { workoutActivity } from '../src/engine/activity';
import { snapshotFromHistory } from '../src/engine/leaderboard';
import { analyticsSummary, analyticsVolumeByWeek, volumeByWeek } from '../src/engine/trends';
import { todayCandidates } from '../src/engine/coach';
import { calculateSetLoad, convertProfileUnit, getDayPrescription, resolveTrainingMax, roundLoad } from '../src/engine/jnt2Engine';
import { createWorkoutSession, logSet } from '../src/engine/sessionEngine';
import { suggestFromHistory, suggestRmLoad } from '../src/engine/suggestions';
import { warmupSets } from '../src/engine/warmup';
import { swapKey } from '../src/program/swapOptions';
import type { WeightUnit } from '../src/types';
import { completeSession, profile } from './helpers';

test('70% and 57.5% round exact halves up in both units while adjacent values stay on their own side', () => {
  const squat = getDayPrescription(1, 1).exercises[0].prescribedSets[1];
  const bench = getDayPrescription(4, 4).exercises.find((slot) => slot.slotId === 'd4-t2a')!.prescribedSets[0];
  for (const [unit, step, squatTm, benchTm, squatLoad, benchLoad] of [
    ['lb', 5, 175, 100, 125, 60],
    ['kg', 2.5, 87.5, 50, 62.5, 30],
  ] as const) {
    const p = profile({ unit, equipmentIncrement: step, trainingMaxes: { squat: squatTm, bench: benchTm } });
    for (const [set, tm, expected] of [[squat, squatTm, squatLoad], [bench, benchTm, benchLoad]] as const) {
      const value = tm * set.percentage!;
      assert.equal(calculateSetLoad(set, p), expected);
      assert.equal(roundLoad(value, step), expected);
      assert.equal(roundLoad(value - 1e-10, step), expected - step);
      assert.equal(roundLoad(value + 1e-10, step), expected);
    }
  }
});

test('RM back-offs, rep estimates, history suggestions and warm-ups use the same half-up rule', () => {
  const p = profile();
  const day = getDayPrescription(7, 1, p);
  const session = createWorkoutSession(p, day, 100);
  const exercise = session.exercises[0];
  const rm = exercise.sets[0];
  const logged = logSet(session, exercise.slotId, rm.setId, rm.prescribedReps, 150, 1, 101);
  assert.equal(calculateSetLoad(day.exercises[0].prescribedSets[1], p, 150), 130); // 85% = 127.5
  assert.equal(logged.exercises[0].sets[1].load, 130);
  assert.equal(suggestRmLoad(122.5, 2, 5), 125);
  const prior = single('lb', 122.5);
  prior.exercises[0].sets[0].actualReps = 2;
  assert.equal(suggestFromHistory(prior.exercises[0].exerciseId, 2, [prior], 'lb', 5), 125);
  const warmup = warmupSets({ topLoad: 30.25, topReps: 5, barbell: 10, increment: 0.1 });
  assert.equal(warmup.find((step) => step.label === '60%')?.load, 18.2);
});

test('unit changes convert each saved variation independently and leave archived prescriptions intact', () => {
  const first = getDayPrescription(1, 1).exercises[0];
  const pounds = profile({
    exerciseSwaps: { [swapKey(first.slotId, first.exerciseId)]: 'front-squat' },
    variationTrainingMaxes: { 'front-squat:1': 200, 'front-squat:2': 220, 'deadlift:2': 275 },
    cycles: [{ id: 'c1', number: 1, startedAt: 1, endedAt: 2, trainingMaxes: { squat: 315 } }],
  });
  const history = completeSession(pounds);
  const snapshot = structuredClone({ pounds, history });
  const kg = convertProfileUnit(pounds, 'kg');
  assert.deepEqual(kg.variationTrainingMaxes, { 'front-squat:1': 90, 'front-squat:2': 100, 'deadlift:2': 125 });
  assert.equal(resolveTrainingMax(kg, 'deadlift', 1, 'deadlift').value, null);
  const metricSession = createWorkoutSession(kg, getDayPrescription(1, 1, kg), 2000);
  assert.equal(metricSession.exercises[0].exerciseId, 'front-squat');
  assert.equal(metricSession.exercises[0].sets[1].load, 62.5);
  const fixed = metricSession.prescriptionSnapshot.exercises[0].prescribedSets[1];
  assert.equal(calculateSetLoad(fixed, metricSession.settingsSnapshot), 62.5);
  assert.equal(calculateSetLoad(fixed, { ...metricSession.settingsSnapshot, variationTrainingMaxes: undefined }), null);
  const again = convertProfileUnit(kg, 'lb');
  assert.deepEqual(again.variationTrainingMaxes, pounds.variationTrainingMaxes);
  assert.deepEqual(again.cycles, snapshot.pounds.cycles);
  assert.deepEqual({ pounds, history }, snapshot);
  assert.equal(convertProfileUnit(kg, 'kg'), kg);
  assert.equal(convertProfileUnit(profile(), 'kg').variationTrainingMaxes, undefined);
});

test('a variation rounding to zero requires a fresh max instead of storing an invalid value', () => {
  const kg = convertProfileUnit(profile({ variationTrainingMaxes: { 'front-squat:1': 1 } }), 'kg');
  assert.deepEqual(kg.variationTrainingMaxes, {});
  assert.equal(resolveTrainingMax(kg, 'squat', 1, 'front-squat').value, null);
});

function single(unit: WeightUnit, load: number) {
  const when = new Date(2024, 4, 8, 12).getTime();
  const session = completeSession(convertProfileUnit(profile(), unit), 1, 1, when);
  session.sessionId = `single-${unit}`;
  const exercise = session.exercises[0];
  session.exercises = [{ ...exercise, sets: [{ ...exercise.sets[0], actualReps: 1, load }] }];
  return session;
}

for (const [load, lb, kg] of [[100, 320, 145], [100.5, 322, 146]]) {
  test(`mixed-unit progress, recaps, analytics and partner totals round once for ${load} lb + ${load} kg`, () => {
    const history = [single('lb', load), single('kg', load)];
    const before = structuredClone(history);
    const now = history[0].completedTime!;
    assert.equal(snapshotFromHistory(profile(), history, now).volumeLb, lb);
    assert.equal(workoutActivity(history[1], history)?.summary.volumeLb, Math.round(load / 0.45359237));
    for (const [unit, expected] of [['lb', lb], ['kg', kg]] as const) {
      assert.equal(analyticsSummary(history, unit, 'all', now).current.volume, expected);
      assert.equal(analyticsVolumeByWeek(history, unit, 'all', now)[0].value, expected);
      assert.equal(volumeByWeek(history, unit)[0].value, expected);
      const p = convertProfileUnit(profile(), unit);
      const markup = renderToStaticMarkup(createElement(ProgressTab, {
        profile: p, history, runs: [], onEditSession() {}, onDeleteSession() {}, onDeleteRun() {},
      }));
      assert.ok(markup.includes(`${expected} ${unit} lifted since tracking began`));
      const recap = todayCandidates({
        now: new Date(2024, 4, 15, 12).getTime(), tone: p.tone, name: p.name, profileId: p.id,
        unit, weeklyGoal: 4, history, week: 2, day: 2, mainLift: 'Bench Press',
      }).find((item) => item.situation === 'weekly_recap');
      assert.ok(recap?.text.includes(`${expected} ${unit}`));
    }
    assert.deepEqual(history, before);
  });
}

test('rounding the display never awards a volume badge before the actual threshold', () => {
  assert.ok(!evaluateBadges(single('lb', 49999.75), []).includes('volume_50k'));
  assert.ok(evaluateBadges(single('lb', 50000), []).includes('volume_50k'));
});
