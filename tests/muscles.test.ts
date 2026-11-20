import assert from 'node:assert/strict';
import test from 'node:test';
import { workoutActivity } from '../src/engine/activity';
import { EXERCISE_MUSCLES, liveMusclesForWorkout, musclesForWorkout, parseMuscleIntensities } from '../src/engine/muscles';
import { knownExercises } from '../src/program/extraCatalog';
import { EXERCISE_CATALOG } from '../src/program/exerciseCatalog';
import { getDayPrescription, PRESCRIPTION_DATASET } from '../src/program/prescriptions';
import { createWorkoutSession, logSet, undoSet } from '../src/engine/sessionEngine';
import type { LoggedExercise } from '../src/types';
import { completeSession, profile } from './helpers';

test('every program, swap, and suggested exercise has an explicit muscle mapping', () => {
  const ids = new Set(knownExercises().map((exercise) => exercise.id));
  for (const day of PRESCRIPTION_DATASET) for (const exercise of day.exercises) ids.add(exercise.exerciseId);
  assert.deepEqual([...ids].filter((id) => !EXERCISE_MUSCLES[id]).sort(), []);
});

test('every app exercise has complete swap compatibility metadata', () => {
  const programIds = new Set(PRESCRIPTION_DATASET.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)));
  for (const id of programIds) assert.ok(EXERCISE_CATALOG[id], `${id} needs catalog metadata`);
  for (const [id, entry] of Object.entries(EXERCISE_CATALOG)) {
    assert.ok(entry.stimulus && entry.loading, `${id} needs a stimulus and loading class`);
    assert.ok(entry.reps.min >= 1 && entry.reps.max >= entry.reps.min, `${id} needs a valid rep range`);
    assert.ok(EXERCISE_MUSCLES[id], `${id} needs a muscle mapping`);
  }
});

test('completed primary and secondary work becomes a normalized 1 to 100 intensity map', () => {
  const session = completeSession(profile(), 1, 1);
  session.exercises = [{
    slotId: 'bench', exerciseId: 'bench-press', exerciseName: 'Bench Press', tier: 'T1', status: 'work', sourceRefs: [],
    sets: [
      { setId: '1', type: 'straight', prescribedReps: 5, actualReps: 5, load: 100, unit: 'lb', completed: true },
      { setId: '2', type: 'straight', prescribedReps: 5, actualReps: 5, load: 100, unit: 'lb', completed: true },
      { setId: '3', type: 'straight', prescribedReps: 5, actualReps: null, load: null, unit: 'lb', completed: false },
    ],
  } as LoggedExercise];
  assert.deepEqual(musclesForWorkout(session), { chest: 100, triceps: 100, front_delts: 50 });
});

test('known custom names and extras count, while unknown custom exercises are ignored safely', () => {
  const session = completeSession(profile(), 1, 1);
  const done = [{ setId: '1', type: 'straight' as const, prescribedReps: 10, actualReps: 10, load: 20, unit: 'lb' as const, completed: true }];
  session.exercises = [
    { slotId: 'known', exerciseId: 'custom-biceps-curl', exerciseName: 'Biceps Curl', tier: 'T3a', status: 'work', sourceRefs: [], sets: done, isExtra: true },
    { slotId: 'unknown', exerciseId: 'custom-mystery-move', exerciseName: 'Mystery Move', tier: 'T3b', status: 'work', sourceRefs: [], sets: done, isExtra: true },
  ];
  assert.deepEqual(musclesForWorkout(session), { biceps: 100, forearms: 50 });
});

test('the live map starts neutral, grows after each completed set, and recedes on undo', () => {
  const p = profile();
  let session = createWorkoutSession(p, getDayPrescription(1, 1, p), 1_000);
  assert.deepEqual(liveMusclesForWorkout(session), {});
  const squat = session.exercises.find((exercise) => exercise.slotId === 'd1-t1-primary')!;
  session = logSet(session, squat.slotId, squat.sets[0].setId, squat.sets[0].prescribedReps, 100, 2, 2_000);
  const first = liveMusclesForWorkout(session);
  session = logSet(session, squat.slotId, squat.sets[1].setId, squat.sets[1].prescribedReps, 100, 2, 3_000);
  const second = liveMusclesForWorkout(session);
  assert.ok((first.quads ?? 0) > 0 && (second.quads ?? 0) > (first.quads ?? 0));
  session = undoSet(session, squat.slotId, squat.sets[1].setId, 4_000);
  assert.deepEqual(liveMusclesForWorkout(session), first);
});

test('workout posts include only the aggregate map and the public parser drops bad entries', () => {
  const session = completeSession(profile(), 1, 1);
  const post = workoutActivity(session, []);
  assert.ok(post?.summary.muscles);
  assert.ok(!JSON.stringify(post?.summary).includes('exerciseId'));
  assert.deepEqual(parseMuscleIntensities({ chest: 100, lats: 1, made_up: 2, quads: 101, hamstrings: 0, glutes: 2.5 }), { chest: 100, lats: 1 });
  assert.equal(parseMuscleIntensities('bad'), undefined);
});

test('muscle mappings are anatomically sound', () => {
  const m = EXERCISE_MUSCLES;
  for (const [id, entry] of Object.entries(m)) {
    assert.ok(entry.primary.length > 0, `${id} needs a primary muscle`);
    assert.equal(new Set([...entry.primary, ...entry.secondary]).size, entry.primary.length + entry.secondary.length, `${id} lists a muscle twice`);
  }
  const hits = (id: string, group: string) => [...m[id].primary, ...m[id].secondary].includes(group as never);
  // Prime movers for the main lifts.
  for (const [id, groups] of Object.entries({
    'back-squat': ['quads', 'glutes'], 'front-squat': ['quads'], 'deadlift': ['hamstrings', 'glutes', 'spinal_erectors'],
    'romanian-deadlift': ['hamstrings', 'glutes'], 'bench-press': ['chest', 'triceps'], 'military-press': ['front_delts', 'triceps'],
    'pull-ups': ['lats'], 'seated-cable-row': ['lats', 'upper_back'], 'hip-thrust': ['glutes'], 'leg-curl': ['hamstrings'],
    'leg-extension': ['quads'], 'biceps-curl': ['biceps'], 'triceps-pushdown': ['triceps'], 'lateral-raise': ['side_delts'],
    'rear-delt-fly': ['rear_delts'], 'standing-calf-raise': ['calves'], 'shrugs': ['traps'], 'cable-crunch': ['abs'],
  })) for (const group of groups) assert.ok(m[id].primary.includes(group as never), `${id} should train ${group} as a primary muscle`);
  // Things that must not be credited.
  for (const [id, group] of [['bench-press', 'quads'], ['bench-press', 'hamstrings'], ['back-squat', 'biceps'], ['biceps-curl', 'triceps'],
    ['leg-curl', 'quads'], ['leg-extension', 'hamstrings'], ['lat-pulldown', 'quads'], ['triceps-pushdown', 'biceps'], ['cable-crunch', 'chest']]) {
    assert.ok(!hits(id, group), `${id} should not credit ${group}`);
  }
  // Pushes work the triceps, pulls the biceps, never the other way round.
  for (const id of ['bench-press', 'incline-bench', 'military-press', 'dips']) assert.ok(hits(id, 'triceps') && !hits(id, 'biceps'), `${id} is a push`);
  for (const id of ['lat-pulldown', 'pull-ups', 'seated-cable-row', 'one-arm-db-row']) assert.ok(hits(id, 'biceps') && !hits(id, 'triceps'), `${id} is a pull`);
});
