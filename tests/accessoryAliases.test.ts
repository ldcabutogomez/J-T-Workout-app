import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalExtraId, isLowerAccessory } from '../src/program/extraCatalog';
import { getDayPrescription } from '../src/program/prescriptions';
import { addExtraExercise, createWorkoutSession, finalizeSession, lastExtraSet, logSet, swapExercise } from '../src/engine/sessionEngine';
import { lastLoggedFor, suggestFromHistory } from '../src/engine/suggestions';
import type { LoadNotation } from '../src/types';
import { completeSession, profile } from './helpers';

const aliases = [
  ['romanian-deadlift', 'Romanian Deadlift', 'barbell_total', ['RDL', 'RDLs', 'r.d.l.s', 'R D L', 'Romanian deadlifts', 'Romanian dead lifts']],
  ['bulgarian-split-squat', 'Bulgarian Split Squat', 'per_dumbbell', ['Bulgarian split squats', 'Bulgarian squats', 'Bulgarian squat', 'Bulgarian-split squat']],
  ['hip-thrust', 'Hip Thrust', 'barbell_total', ['Hip thrusts', 'HIP THRUST', 'hip-thrust', 'hipthrusts']],
] as const;

const fresh = (week = 1, day = 1) => createWorkoutSession(profile(), getDayPrescription(week, day), 500);

test('lower accessory spellings share canonical names and slots while other variations keep a separate identity', () => {
  for (const [id, name, notation, spellings] of aliases) {
    assert(isLowerAccessory(id));
    for (const spelling of spellings) {
      assert.equal(canonicalExtraId(spelling), id);
      const once = addExtraExercise(fresh(), spelling);
      const extra = once.exercises.at(-1)!;
      assert.equal(extra.exerciseName, name);
      assert.equal(extra.exerciseId, id);
      assert.equal(extra.slotId, 'extra-' + id);
      assert.equal(extra.loadNotation, notation);
      assert.equal(extra.sets[0].load, null);
      for (const other of [...spellings, name]) assert.throws(() => addExtraExercise(once, other), /already in this workout/);
    }
  }
  assert.equal(canonicalExtraId('Single-leg RDL'), 'single-leg-rdl');
  assert.equal(canonicalExtraId('Leg Curls'), 'leg-curls');
  assert(!isLowerAccessory('stiff-leg-deadlift'));
});

test('a program substitution cannot collide with an optional accessory in either order', () => {
  const swap = profile({ exerciseSwaps: { 'd3-t2b::stiff-leg-deadlift': 'romanian-deadlift' } });
  const extra = addExtraExercise(fresh(8, 3), 'RDLs');
  assert.throws(() => swapExercise(extra, 'd3-t2b', swap), /already in this workout/);
  const swapped = swapExercise(fresh(8, 3), 'd3-t2b', swap);
  assert.throws(() => addExtraExercise(swapped, 'R.D.L.'), /already in this workout/);
  const custom = profile({ exerciseCustomizations: { 'd1-t2b': 'Hip thrusts' } });
  const named = createWorkoutSession(custom, getDayPrescription(1, 1, custom));
  assert.throws(() => addExtraExercise(named, 'Hip Thrust'), /already in this workout/);
});

function logged(name: string, notation: LoadNotation | undefined, load: number, time: number, id = 'p1') {
  const session = addExtraExercise(completeSession(profile({ id }), 1, 1, time), name);
  const ex = session.exercises.at(-1)!;
  ex.loadNotation = notation;
  return finalizeSession(logSet(session, ex.slotId, ex.sets[0].setId, 10, load, 2, time + 3), time + 4);
}

test('new loads and rep suggestions use matching movements, lifters and equipment only', () => {
  const bar = logged('RDLs', 'barbell_total', 135, 100);
  const db = logged('RDLs', 'per_dumbbell', 35, 200);
  const old = logged('RDLs', undefined, 250, 300);
  const other = logged('RDLs', 'barbell_total', 250, 400, 'p2');
  const history = [old, db, bar];
  const before = structuredClone(history);
  assert.deepEqual(lastExtraSet(history, 'RDL', 'lb'), { load: 135, reps: 10 });
  assert.equal(lastExtraSet(history, 'RDL', 'lb', 'per_dumbbell')?.load, 35);
  assert.equal(lastExtraSet(history, 'RDL', 'lb', 'machine_stack'), null);
  assert.equal(lastLoggedFor('romanian-deadlift', history, 'barbell_total')?.load, 135);
  assert.equal(suggestFromHistory('romanian-deadlift', 10, [old, db], 'lb', 5), null);
  const swapped = profile({ exerciseSwaps: { 'd3-t2b::stiff-leg-deadlift': 'romanian-deadlift' } });
  const added = addExtraExercise(fresh(), 'RDL', [...history, other]);
  assert.equal(added.exercises.at(-1)?.sets[0].load, 135);
  const next = swapExercise(fresh(8, 3), 'd3-t2b', swapped, [...history, other]);
  assert.equal(next.exercises.find((e) => e.slotId === 'd3-t2b')?.sets[0].load, 135);
  assert.deepEqual(history, before);
});

test('bodyweight zero is remembered. A legacy Bulgarian load with unspecified notation never seeds a dumbbell', () => {
  const body = logged('Bulgarian Squats', 'added_bodyweight', 0, 100);
  const old = logged('Bulgarian Squats', 'unspecified', 80, 200);
  assert.deepEqual(lastExtraSet([body, old], 'bulgarian-split-squat', 'lb', 'added_bodyweight'), { load: 0, reps: 10 });
  assert.equal(addExtraExercise(fresh(), 'Bulgarian Squats', [body, old]).exercises.at(-1)!.sets[0].load, null);
});
