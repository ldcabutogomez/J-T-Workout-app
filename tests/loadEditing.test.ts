import assert from 'node:assert/strict';
import test from 'node:test';
import { getDayPrescription } from '../src/engine/jnt2Engine';
import {
  allRequiredSetsLogged, chooseBackoffLoad, clearSuggestedLoads, createWorkoutSession, finalizeSession, logSet, undoSet,
} from '../src/engine/sessionEngine';
import { sessionCredit } from '../src/engine/sessionValidity';
import { prescriptionSummary } from '../src/program/prescriptionSummary';
import { profile } from './helpers';

test('all 80 Block 1 corrections retain fixed back-offs, including a missed attempt and a declined rep-out', () => {
  for (const [unit, equipmentIncrement] of [['lb', 5], ['lb', 2.5], ['kg', 2.5], ['kg', 1.25]] as const) {
    for (let week = 1; week <= 5; week++) for (let day = 1; day <= 4; day++) {
      const p = profile({ unit, equipmentIncrement });
      const initial = createWorkoutSession(p, getDayPrescription(week, day, p));
      const { slotId, sets } = initial.exercises[0];
      const top = sets[0];
      const hit = logSet(initial, slotId, top.setId, top.prescribedReps, 150, 2);
      const undone = undoSet(hit, slotId, top.setId);
      let draft = logSet(undone, slotId, top.setId, top.prescribedReps - 1, 135, 1);
      for (const state of [hit, undone, draft]) {
        const exercise = state.exercises[0];
        assert.deepEqual(exercise.sets.slice(1), sets.slice(1));
        assert.ok(!exercise.manualLoadDecisionPending && !exercise.rmMismatchWarning);
        assert.deepEqual(state.prescriptionSnapshot, initial.prescriptionSnapshot);
      }
      for (const exercise of draft.exercises) for (const set of exercise.sets) {
        if (!set.completed) draft = logSet(draft, exercise.slotId, set.setId, set.prescribedReps, set.load ?? 25, 2, 500, !!set.isAmrap);
      }
      assert.ok(allRequiredSetsLogged(draft));
      assert.equal(finalizeSession(draft).status, 'completed');
      assert.equal(initial.exercises[0].sets[0].completed, false);
    }
  }
});

test('relogging an older damaged draft repairs only missing fixed loads using its own settings', () => {
  const p = profile({ trainingMaxes: { squat: 175, deadlift: 300 } });
  const session = createWorkoutSession(p, getDayPrescription(1, 1, p));
  const first = session.exercises[0];
  first.manualLoadDecisionPending = true;
  first.sets[1].load = null;
  first.sets[2].load = 0;
  first.sets[2].userLoadOverride = true;
  first.sets[3].load = 95;
  first.sets[3].completed = true;
  first.sets[3].actualReps = 8;
  delete session.settingsSnapshot.variationTrainingMaxes;
  p.trainingMaxes.squat = 500;
  const corrected = logSet(session, first.slotId, first.sets[0].setId, 9, 120, 1).exercises[0];
  assert.deepEqual(corrected.sets.map(set => set.load), [120, 125, 0, 95]);
  assert.deepEqual(corrected.sets[3], first.sets[3]);
  assert.equal(corrected.manualLoadDecisionPending, false);
  assert.equal(first.sets[1].load, null);
});

test('achieved-RM work follows the corrected load, a miss requires a choice and manual work survives', () => {
  for (let week = 7; week <= 11; week++) {
    const p = profile();
    const draft = createWorkoutSession(p, getDayPrescription(week, 1, p));
    const { slotId, sets: [top, second] } = draft.exercises[0];
    const hit = logSet(draft, slotId, top.setId, top.prescribedReps, 200, 1);
    const logged = logSet(hit, slotId, second.setId, 1, 123, 2);
    const undone = undoSet(logged, slotId, top.setId);
    assert.ok(!undone.exercises[0].manualLoadDecisionPending);
    assert.ok(undone.exercises[0].sets.slice(2).every(s => s.load === null));
    const corrected = logSet(undone, slotId, top.setId, top.prescribedReps, 100, 1);
    assert.ok(corrected.exercises[0].sets.slice(2).every(s => s.load === (week <= 9 ? 85 : 90)));
    const miss = logSet(undone, slotId, top.setId, top.prescribedReps - 1, 160, 1);
    assert.equal(miss.exercises[0].manualLoadDecisionPending, true);
    const decided = chooseBackoffLoad(miss, slotId, 125);
    const retried = logSet(undoSet(decided, slotId, top.setId), slotId, top.setId, top.prescribedReps, 110, 2);
    assert.ok(retried.exercises[0].sets.slice(2).every(s => s.load === 125 && s.userLoadOverride));
    assert.deepEqual(retried.exercises[0].sets[1], logged.exercises[0].sets[1]);
  }
});

test('MRS follows the corrected first load and a deliberate reset preserves completed sets', () => {
  const draft = createWorkoutSession(profile(), getDayPrescription(1, 1));
  const { slotId, sets: [first, second] } = draft.exercises.find(e => e.slotId === 'd1-t3b')!;
  const rows = (session: typeof draft) => session.exercises.find(e => e.slotId === slotId)!.sets;
  const logged = logSet(logSet(draft, slotId, first.setId, 20, 45, 1), slotId, second.setId, 13, 40, 2);
  const undone = undoSet(logged, slotId, first.setId);
  assert.deepEqual(rows(undone).map(s => s.load), [null, 40, null, null]);
  const fixed = logSet(undone, slotId, first.setId, 20, 55, 2);
  assert.deepEqual(rows(fixed).map(s => s.load), [55, 40, 55, 55]);
  assert.deepEqual(rows(clearSuggestedLoads(fixed, slotId)).map(s => s.load), [55, 40, null, null]);
});

test('weekly previews distinguish attempts, exact back-offs, load basis and optional final AMRAP', () => {
  const p = profile();
  const expected = [
    [10, 3, 6, 70], [8, 3, 5, 75], [6, 3, 4, 80], [4, 3, 3, 82.5], [2, 4, 2, 85], [1],
    [6, 5, 3, 85], [4, 5, 2, 85], [2, 5, 1, 85], [5, 3, 2, 90], [3, 3, 1, 90], [1],
  ];
  for (const [i, [target, count, reps, percent]] of expected.entries()) {
    const lines = prescriptionSummary(getDayPrescription(i + 1, 1, p).exercises[0], p);
    assert.equal(lines[0], target + 'RM ' + (count ? 'attempt' : 'test') + ' · choose your load');
    assert.equal(lines.length, count ? 2 : 1);
    if (!count) continue;
    const source = i < 5 ? 'Block 1 squat TM · ' + percent * 2 + ' lb' : 'today’s achieved RM load';
    assert.equal(lines[1], 'Then ' + count + ' × ' + reps + ' at ' + percent + '% of ' + source + ' · optional AMRAP on the final set');
  }
  const changed = profile({ exerciseSwaps: { 'd1-t1-primary::back-squat': 'front-squat' } });
  const variation = getDayPrescription(1, 1, changed).exercises[0];
  assert.match(prescriptionSummary(variation, changed)[1], /Front Squat TM · TM needed/);
  changed.variationTrainingMaxes = { 'front-squat:1': 175 };
  assert.match(prescriptionSummary(variation, changed)[1], /Front Squat TM · 125 lb/);
  assert.match(prescriptionSummary(getDayPrescription(7, 4).exercises[1], p)[1], /4 additional MRS.*5 logged sets/);
});

test('both previews disclose the source differences without changing the schedule or Week 12 credit', () => {
  const p = profile();
  for (let week = 1; week <= 12; week++) {
    const squat = getDayPrescription(week, 3).exercises.find(s => s.tier === (week <= 6 ? 'T1' : 'T2a'))!;
    assert.equal(squat.exerciseId, 'back-squat');
    assert.match(prescriptionSummary(squat, p).join(' '), /Front Squat/);
  }
  for (let week = 2; week <= 5; week++) {
    const bench = getDayPrescription(week, 4).exercises.find(s => s.tier === 'T2a')!;
    assert.match(prescriptionSummary(bench, p).join(' '), /kg sheet lists 4 × 10/);
  }
  for (const day of [2, 3]) {
    const prescription = getDayPrescription(12, day);
    assert.match(prescriptionSummary(prescription.exercises[1], p).join(' '), /½ credit/);
    const draft = createWorkoutSession(p, prescription);
    const { slotId, sets } = draft.exercises[0];
    assert.equal(sessionCredit(finalizeSession(logSet(draft, slotId, sets[0].setId, 1, 200, 1))), 0.5);
  }
});
