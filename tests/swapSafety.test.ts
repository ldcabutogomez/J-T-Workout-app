import assert from 'node:assert/strict';
import test from 'node:test';
import { addExtraExercise, createWorkoutSession, logSet, swapExercise } from '../src/engine/sessionEngine';
import { getDayPrescription, PRESCRIPTION_DATASET } from '../src/program/prescriptions';
import { getSwapOptions, swapKey } from '../src/program/swapOptions';
import { profile } from './helpers';

const first = 'd2-t1-primary';
const second = 'd2-t2a';
const pair = {
  [swapKey(first, 'bench-press')]: 'close-grip-bench',
  [swapKey(second, 'close-grip-bench')]: 'incline-bench',
};
const fresh = (week: number, day: number, p = profile()) =>
  createWorkoutSession(p, getDayPrescription(week, day, p), 1_000);

test('a later fallback also blocks an earlier dependent swap when a programmed movement returns', () => {
  const p = profile({ exerciseSwaps: pair });
  const active = getDayPrescription(11, 2, p).exercises;
  assert.deepEqual(active.slice(0, 2).map(e => e.exerciseId), ['close-grip-bench', 'incline-bench']);
  const next = getDayPrescription(1, 2, p).exercises;
  assert.deepEqual(next.slice(0, 3).map(e => e.exerciseId), ['bench-press', 'close-grip-bench', 'incline-bench']);
  assert.deepEqual(next.slice(0, 2).map(e => e.swapReview?.reason), ['duplicate', 'duplicate']);
  assert.deepEqual(p.exerciseSwaps, pair);
});

test('every conflicting pair of supported swaps in all 48 workouts leaves only programmed repeats', () => {
  let checked = 0;
  const clashes: string[] = [];
  for (const day of PRESCRIPTION_DATASET) {
    const slots = day.exercises.filter(slot => slot.setCount);
    const alternatives = slots.map(slot => getSwapOptions(slot)?.alternatives ?? []);
    for (const [i, left] of slots.entries()) for (const [j, right] of slots.entries()) {
      if (i >= j) continue;
      for (const a of alternatives[i]) for (const b of alternatives[j]) {
        if (a.id !== b.id && a.id !== right.exerciseId && b.id !== left.exerciseId) continue;
        checked++;
        const exerciseSwaps = {
          [swapKey(left.slotId, left.exerciseId)]: a.id,
          [swapKey(right.slotId, right.exerciseId)]: b.id,
        };
        const actual = getDayPrescription(day.week, day.dayNumber, profile({ exerciseSwaps })).exercises.filter(slot => slot.setCount);
        const conflict = actual.some(slot => slot.swappedFrom && actual.some(other =>
          other.slotId !== slot.slotId && other.exerciseId === slot.exerciseId));
        if (conflict) clashes.push(`W${day.week}D${day.dayNumber} ${a.id} + ${b.id}`);
      }
    }
  }
  assert.ok(checked >= 1_332);
  assert.equal(clashes.length, 0, `${clashes.length} collisions in ${checked} pairs. First was ${clashes[0]}`);
});

test('reverting replaces the whole snapshot and clears stale review, warm-up and load state', () => {
  const base = fresh(1, 1);
  const slotId = base.exercises[0].slotId;
  const p = profile({ exerciseSwaps: { [swapKey(slotId, 'back-squat')]: 'front-squat' } });
  const swapped = swapExercise(base, slotId, p);
  const prior = swapped.exercises[0];
  prior.warmupsDone = ['warmup-1'];
  prior.userNote = 'Check rack height';
  prior.sets[0].load = 777;
  prior.sets[0].userLoadOverride = true;
  prior.sets[0].rir = 0;
  const before = structuredClone(swapped);
  const reverted = swapExercise(swapped, slotId, profile());
  assert.deepEqual(reverted.prescriptionSnapshot, base.prescriptionSnapshot);
  assert.equal(reverted.exercises[0].userNote, prior.userNote);
  assert.equal(reverted.exercises[0].swappedFrom, undefined);
  assert.equal(reverted.exercises[0].warmupsDone, undefined);
  assert.deepEqual(reverted.exercises[0].sets, base.exercises[0].sets);
  assert.deepEqual(swapped, before);

  const reviewed = fresh(1, 2, profile({ exerciseSwaps: pair }));
  assert.equal(reviewed.prescriptionSnapshot.exercises[1].swapReview?.reason, 'duplicate');
  const clear = swapExercise(reviewed, second, profile());
  assert.equal(clear.prescriptionSnapshot.exercises[1].swapReview, undefined);
  assert.equal(clear.exercises[1].swapReview, undefined);
});

test('a new variation TM refreshes only suggested loads, keeping the same movement’s manual input and warm-ups', () => {
  const slotId = 'd1-t1-primary';
  const p = profile({ exerciseSwaps: { [swapKey(slotId, 'back-squat')]: 'front-squat' } });
  const draft = fresh(1, 1, p);
  const exercise = draft.exercises[0];
  exercise.warmupsDone = ['warmup-1'];
  exercise.sets[0].load = 145;
  exercise.sets[0].userLoadOverride = true;
  const updated = swapExercise(draft, slotId, { ...p, variationTrainingMaxes: { 'front-squat:1': 200 } });
  assert.deepEqual(updated.exercises[0].warmupsDone, exercise.warmupsDone);
  assert.deepEqual(updated.exercises[0].sets[0], exercise.sets[0]);
  assert.equal(updated.exercises[0].sets[1].load, 140);
});

test('reversion cannot occupy a different active slot even if the full profile would revert both', () => {
  const p = profile({ exerciseSwaps: pair });
  const draft = fresh(11, 2, p);
  const session = logSet(draft, first, draft.exercises[0].sets[0].setId, 3, 145, 2);
  const before = structuredClone(session);
  assert.throws(() => swapExercise(session, second, profile()), /already in this workout/);
  const options = getSwapOptions(session.exercises[1], [session.exercises[0]])!;
  assert.match(options.originalDisabledReason ?? '', /already in this workout/);
  const another = swapExercise(session, second, profile({ exerciseSwaps: { [swapKey(second, 'close-grip-bench')]: 'floor-press' } }));
  assert.deepEqual(another.exercises[0], session.exercises[0]);
  assert.deepEqual(another.prescriptionSnapshot.exercises[0], session.prescriptionSnapshot.exercises[0]);
  assert.equal(another.settingsSnapshot.exerciseSwaps?.[swapKey(first, 'bench-press')], 'close-grip-bench');
  assert.deepEqual(session, before);
});

test('canonical extra and custom names block aliases in picker, prescription and active session', () => {
  const p = profile({ exerciseSwaps: { 'd3-t2b::stiff-leg-deadlift': 'romanian-deadlift' } });
  const draft = addExtraExercise(fresh(8, 3), 'R.D.L.s');
  const selected = draft.exercises.find(e => e.slotId === 'd3-t2b')!;
  const options = getSwapOptions(selected, [draft.exercises.at(-1)!])!;
  assert.match(options.alternatives.find(a => a.id === 'romanian-deadlift')?.disabledReason ?? '', /already in this workout/);
  assert.throws(() => swapExercise(draft, selected.slotId, p), /already in this workout/);
  const custom = fresh(8, 3, { ...p, exerciseCustomizations: { 'd3-t2c': 'R D L' } });
  assert.equal(custom.exercises.find(e => e.slotId === selected.slotId)?.swapReview?.reason, 'duplicate');
});

test('Day 3 programmed squat pair survives a swap and reversion, and test restrictions hold in session', () => {
  const p = profile({ exerciseSwaps: { 'd3-t1-primary::back-squat': 'front-squat' } });
  for (let week = 1; week <= 5; week++) {
    const draft = fresh(week, 3, p);
    assert.equal(getSwapOptions(draft.exercises[0], [draft.exercises[1]])?.originalDisabledReason, undefined);
    const reverted = swapExercise(draft, 'd3-t1-primary', profile());
    assert.deepEqual(reverted.exercises.slice(0, 2).map(e => e.exerciseId), ['back-squat', 'back-squat']);
  }
  for (const week of [6, 12]) {
    const testDay = fresh(week, 2);
    const unsafe = profile({ exerciseSwaps: { [swapKey(first, 'bench-press')]: 'db-bench-press' } });
    assert.equal(getDayPrescription(week, 2, unsafe).exercises[0].swapReview?.reason, 'ineligible');
    assert.throws(() => swapExercise(testDay, first, unsafe), /1RM test/);
    assert.throws(() => swapExercise({ ...testDay, status: 'completed' }, first, profile()), /completed|active/);
  }
});

test('every enabled picker choice on all 48 days matches a fresh start, then reverses exactly', () => {
  const base = profile();
  let applied = 0;
  let disabled = 0;
  let rescaled = 0;
  for (const day of PRESCRIPTION_DATASET) {
    const session = createWorkoutSession(base, day, 1_000);
    for (const slot of session.exercises) {
      const siblings = session.exercises.filter(other => other !== slot);
      const options = getSwapOptions(slot, siblings);
      for (const item of options?.alternatives ?? []) {
        const key = swapKey(slot.slotId, slot.exerciseId);
        const p = profile({ exerciseSwaps: { [key]: item.id } });
        if (item.disabledReason) {
          assert.throws(() => swapExercise(session, slot.slotId, p), /already in this workout/);
          disabled++;
          continue;
        }
        const expected = fresh(day.week, day.dayNumber, p);
        const active = swapExercise(session, slot.slotId, p);
        assert.deepEqual(active.exercises, expected.exercises);
        assert.deepEqual(active.prescriptionSnapshot, expected.prescriptionSnapshot);
        const selected = active.exercises.find(row => row.slotId === slot.slotId)!;
        if (slot.targetRM !== selected.targetRM) {
          rescaled++;
          assert.equal(selected.swappedFrom?.repTarget, slot.targetRM);
          assert.equal(selected.sets.length, slot.sets.length);
          assert.match(item.schemeSummary ?? '', /set count unchanged/);
          assert.deepEqual(getSwapOptions(selected, siblings)?.alternatives, options?.alternatives);
        }
        const reverted = swapExercise(active, slot.slotId, base);
        assert.deepEqual(reverted.exercises, session.exercises);
        assert.deepEqual(reverted.prescriptionSnapshot, session.prescriptionSnapshot);
        applied++;
      }
    }
  }
  assert.ok(applied >= 1_450);
  assert.ok(disabled >= 134);
  assert.ok(rescaled >= 26);
});

test('variation max edits use the correct block for tests, achieved-RM starts and straight sets', () => {
  for (const week of [1, 6, 7, 11, 12]) {
    const slotId = 'd1-t1-primary';
    const block = week <= 6 ? 1 : 2;
    const key = `front-squat:${block}`;
    const p = profile({
      exerciseSwaps: { [swapKey(slotId, 'back-squat')]: 'front-squat' },
      variationTrainingMaxes: { 'front-squat:1': 150, 'front-squat:2': 250 },
    });
    const swapped = swapExercise(fresh(week, 1), slotId, p);
    assert.deepEqual(swapped.settingsSnapshot.variationTrainingMaxes, { [key]: p.variationTrainingMaxes![key] });
    assert.deepEqual(swapped.exercises[0].sets, fresh(week, 1, p).exercises[0].sets);
    const cleared = swapExercise(swapped, slotId, { ...p, variationTrainingMaxes: {} });
    assert.ok(cleared.exercises[0].sets.every(set => set.load === null));
    assert.equal(cleared.settingsSnapshot.variationTrainingMaxes?.[key], undefined);
  }
  const p = profile({
    exerciseSwaps: { 'd2-t2a::close-grip-bench': 'floor-press' },
    variationTrainingMaxes: { 'floor-press:2': 200 },
  });
  const swapped = swapExercise(fresh(7, 2), second, p);
  assert.ok(swapped.exercises[1].sets.every(set => set.load === 140));
  const otherUnit = { ...p, unit: 'kg' as const, variationTrainingMaxes: { 'floor-press:2': 90 } };
  const same = swapExercise(swapped, second, otherUnit);
  assert.deepEqual(same.exercises[1].sets, swapped.exercises[1].sets);
  assert.equal(same.settingsSnapshot.variationTrainingMaxes?.['floor-press:2'], 200);
});
