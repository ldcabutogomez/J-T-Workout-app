import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';
import { createWorkoutSession, logSet, undoSet } from '../src/engine/sessionEngine';
import { automaticRestSeconds } from '../src/engine/smartRest';
import { pairExercises } from '../src/engine/supersets';
import { estimateWorkout } from '../src/engine/workoutEstimate';
import { toggleWorkoutTimer } from '../src/lib/workoutTimer';
import { getDayPrescription } from '../src/program/prescriptions';
import { validateBackup } from '../src/storage/db';
import { BACKUP_APP, SCHEMA_VERSION, sanitizeProfile } from '../src/storage/schema';
import type { WorkoutSession } from '../src/types';
import { profile } from './helpers';

const start = Date.UTC(2026, 11, 28, 12);
const owner = profile({ currentWeek: 7, autoStartRest: true });
const initial = createWorkoutSession(owner, getDayPrescription(7, 1, owner), start);
const [squat, deadlift] = initial.exercises;

function log(session: WorkoutSession, index: number, seconds: number) {
  const exercise = session.exercises[index];
  const set = exercise.sets.find(row => !row.completed)!;
  const next = logSet(session, exercise.slotId, set.setId, set.prescribedReps, 100, 2, start + seconds * 1000);
  return {
    next,
    rest: (lifter = owner) => automaticRestSeconds(lifter, next, exercise.slotId, set.setId),
  };
}

test('rest uses the lifter and movement, falls back to the tier and respects opt-out, pause and history edits', () => {
  const { next, rest } = log(initial, 0, 60);
  const preferred = { ...owner, restSecondsByExercise: { [squat.exerciseId]: 105 } };
  assert.equal(rest(preferred), 105);
  assert.equal(rest(), 240);
  assert.equal(log(next, 1, 120).rest(preferred), 150);
  assert.equal(rest({ ...preferred, autoStartRest: false }), undefined);
  for (const session of [toggleWorkoutTimer(next), { ...next, isEditingCompleted: true }]) {
    assert.equal(automaticRestSeconds(preferred, session, squat.slotId, squat.sets[0].setId), undefined);
  }
});

test('superset waits for both movements, including reversed order, unequal pre-pair counts, undo and unpair', () => {
  const partial = log(initial, 0, 60).next;
  const pair = pairExercises(partial, squat.slotId, deadlift.slotId, start + 61000);
  const first = log(pair, 1, 120);
  assert.equal(first.rest(), 0);
  const second = log(first.next, 0, 180);
  assert.equal(second.rest(), 240);
  const preferred = { ...owner, restSecondsByExercise: { [deadlift.exerciseId]: 105 } };
  assert.equal(second.rest(preferred), 105);
  assert.equal(second.rest({ ...owner, restSecondsByExercise: { [deadlift.exerciseId]: 105, [squat.exerciseId]: 80 } }), 80);
  const undone = undoSet(second.next, squat.slotId, squat.sets[1].setId, start + 185000);
  assert.equal(undone.exercises[0].sets[1].restPartnerSlotId, undefined);
  assert.equal(log(undone, 0, 190).rest(), 240);
  const third = log(second.next, 1, 240);
  assert.equal(third.rest(), 0);
  const unpaired = pairExercises(third.next, squat.slotId);
  assert.equal(log(unpaired, 0, 300).rest(), 240);
  const repaired = pairExercises(unpaired, squat.slotId, deadlift.slotId);
  assert.equal(log(repaired, 0, 300).rest(), 0);
  assert.equal(log(third.next, 0, 300).rest(), 240, 'unpairing never mutates the committed draft');
});

test('custom drop stages stay together, short partners release remaining sets and the final set ends auto rest', () => {
  const template = [squat, deadlift].map(({ slotId, exerciseId, exerciseName }, index) => ({
    id: slotId, exerciseId, name: exerciseName,
    sets: index ? [{ id: 'drop', mode: 'drop' as const, reps: 5, stages: 2 }]
      : [1, 2, 3].map(n => ({ id: String(n), mode: 'standard' as const, reps: 10 })),
  }));
  const custom = createCustomWorkoutSession(owner, {
    id: 'pair', name: 'Custom', createdAt: start, updatedAt: start, exercises: template,
  }, start);
  const [a, b] = custom.exercises;
  const pair = pairExercises(custom, a.slotId, b.slotId, start);
  const first = log(pair, 0, 60);
  const stage = log(first.next, 1, 65);
  const closed = log(stage.next, 1, 70);
  const solo = log(closed.next, 0, 120);
  const last = log(solo.next, 0, 180);
  assert.deepEqual([first, stage, closed, solo, last].map(row => row.rest()), [0, 0, 90, 90, 0]);
});

test('saved exercise preferences and an open round survive backup, and damaged optional entries are isolated', () => {
  const lifter = sanitizeProfile({ ...owner, restSecondsByExercise: {
    [squat.exerciseId]: 105, broken: -10, fractional: 4.5, invalid: NaN, tooLong: 86400, '': 90,
  } });
  assert.deepEqual(lifter.restSecondsByExercise, { [squat.exerciseId]: 105 });
  const draft = log(pairExercises(initial, squat.slotId, deadlift.slotId, start), 0, 60).next;
  const backup = {
    app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: start + 61000,
    profiles: [lifter], sessions: [], activeSessions: [draft], runs: [],
  };
  const restored = validateBackup(JSON.parse(JSON.stringify(backup)));
  assert.ok(restored.ok);
  const session = restored.data.activeSessions![0];
  assert.equal(session.exercises[0].sets[0].activeElapsedMs, 60000);
  assert.equal(log(session, 1, 120).rest(restored.data.profiles[0]), 105);
  const bad = structuredClone(backup);
  bad.activeSessions[0].exercises[0].sets[0].activeElapsedMs = -500;
  assert.equal(validateBackup(bad).ok, false);
  assert.ok(validateBackup({ ...backup, version: 11, profiles: [owner], activeSessions: [initial] }).ok);
});

test('finish estimates keep counting down after long breaks and reloading, including undo and legacy active drafts', () => {
  const minute = 60000;
  let baseline = initial;
  for (const at of [60, 120, 180]) baseline = log(baseline, 0, at).next;
  const paused = toggleWorkoutTimer(baseline, start + 210000);
  const resumed = toggleWorkoutTimer(paused, start + 3810000);
  const next = log(resumed, 0, 3840).next;
  const withoutBreak = log(baseline, 0, 240).next;
  const forecast = estimateWorkout(next, minute, start + 3870000);
  assert.deepEqual(forecast, { state: 'timed', remainingMs: 870000, finishAt: start + 4740000 });
  assert.deepEqual(estimateWorkout(withoutBreak, minute, start + 270000),
    { state: 'timed', remainingMs: 870000, finishAt: start + 1140000 });
  const legacy = structuredClone(next);
  for (const set of legacy.exercises[0].sets) delete set.activeElapsedMs;
  assert.deepEqual(estimateWorkout(legacy, minute, start + 3870000), forecast);
  const secondPause = toggleWorkoutTimer(next, start + 3870000);
  const reloaded = JSON.parse(JSON.stringify(secondPause));
  assert.deepEqual(estimateWorkout(reloaded, minute, start + 7460000),
    { state: 'timed', remainingMs: 870000, finishAt: null });
  const secondResume = toggleWorkoutTimer(reloaded, start + 7470000);
  const extraLog = log(secondResume, 0, 7500).next;
  assert.equal(extraLog.exercises[0].sets[4].activeElapsedMs, 300000);
  const undo = undoSet(extraLog, squat.slotId, squat.sets[4].setId, start + 7501000);
  assert.equal(undo.exercises[0].sets[4].activeElapsedMs, undefined);
  assert.deepEqual(estimateWorkout(undo, minute, start + 7501000), estimateWorkout(secondResume, minute, start + 7501000));
});
