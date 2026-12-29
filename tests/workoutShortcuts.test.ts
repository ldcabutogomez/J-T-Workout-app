import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';
import { addExtraExercise, chooseBackoffLoad, createWorkoutSession, logSet } from '../src/engine/sessionEngine';
import { pairExercises } from '../src/engine/supersets';
import { repeatValues, workoutFlow } from '../src/engine/workoutFlow';
import { getDayPrescription } from '../src/program/prescriptions';
import { profile } from './helpers';

function custom() {
  return createCustomWorkoutSession(profile({ unit: 'kg' }), {
    id: 'stations', name: 'Stations', createdAt: 100, updatedAt: 100,
    exercises: ['a', 'b', 'c'].map(id => ({
      id, exerciseId: 'curl', name: 'Curl',
      sets: [{ id: id + '-1', mode: 'standard', reps: 8 }, { id: id + '-2', mode: 'standard', reps: 8 }],
    })),
  }, 1_000);
}

test('Machine busy returns in tap order by slot without rearranging the workout or marking sets complete', () => {
  let session = custom();
  const [a, b, c] = session.exercises;
  const before = structuredClone(session);
  const queue = ['removed', b.slotId, a.slotId, b.slotId];
  const flow = workoutFlow(session, undefined, queue);
  assert.equal(flow.current?.exercise, c);
  assert.deepEqual(flow.waiting, [b.slotId, a.slotId]);
  assert.equal(flow.canDefer, true);
  assert.deepEqual(workoutFlow(session, a.slotId, queue).waiting, [b.slotId], 'an explicit jump releases the station');
  assert.deepEqual(session, before);
  for (const exercise of [c, b, a]) {
    for (const set of exercise.sets) {
      const step = workoutFlow(session, undefined, queue);
      assert.equal(step.current?.set.setId, set.setId);
      assert.equal(step.canDefer, exercise !== a);
      assert.equal(step.requiredDone, false);
      session = logSet(session, exercise.slotId, set.setId, 8, 25, 2, session.updatedTime + 1);
    }
  }
  const done = workoutFlow(session, undefined, queue);
  assert.equal(done.requiredDone, true);
  assert.deepEqual(done.waiting, []);
  assert.equal(done.canDefer, false);
});

test('deferring a superset preserves alternation and the next set even mid-rotation', () => {
  const draft = custom();
  const [a, b, c] = draft.exercises;
  let session = pairExercises(draft, a.slotId, b.slotId, 1_010);
  session = logSet(session, a.slotId, a.sets[0].setId, 8, 20, 2, 1_020);
  assert.equal(workoutFlow(session).current?.exercise.slotId, b.slotId);
  const next = workoutFlow(session, undefined, [b.slotId]);
  assert.equal(next.current?.exercise.slotId, c.slotId);
  assert.deepEqual(next.waiting, [b.slotId, a.slotId]);
  for (const set of c.sets) session = logSet(session, c.slotId, set.setId, 8, 25, 0, session.updatedTime + 1);
  const back = workoutFlow(session, undefined, next.waiting);
  assert.equal(back.current?.set.setId, b.sets[0].setId);
  assert.equal(back.following?.set.setId, a.sets[1].setId);
  assert.equal(back.canDefer, false);
  assert.deepEqual(back.waiting, []);
});

test('required work returns before optional extras across all 48 programmed days', () => {
  for (let week = 1; week <= 12; week++) for (let day = 1; day <= 4; day++) {
    const owner = profile({ currentWeek: week, currentDay: day });
    const session = addExtraExercise(createWorkoutSession(owner, getDayPrescription(week, day, owner), 1_000), 'Hip Thrust', [], 1_010);
    const required = session.exercises.filter(row => !row.isExtra && row.sets.length);
    const queue = required.map(row => row.slotId);
    const current = workoutFlow(session, undefined, queue);
    assert.equal(current.current?.exercise, required[0]);
    assert.equal(current.canDefer, required.length > 1);
    assert.equal(current.requiredDone, false);
    const review = workoutFlow({ ...session, isEditingCompleted: true }, undefined, queue);
    assert.equal(review.canDefer, false);
    assert.deepEqual(review.waiting, []);
  }
});

test('Quick repeat copies only actual weight and reps, including zero, from the same slot and unit', () => {
  const draft = custom();
  const [a] = draft.exercises;
  assert.equal(repeatValues(a, 1), undefined);
  const [first, other] = logSet(draft, a.slotId, a.sets[0].setId, 0, 0, 1, 1_010).exercises;
  assert.deepEqual(repeatValues(first, 1), { load: 0, reps: 0 });
  assert.equal(repeatValues(first, 0), undefined);
  assert.equal(repeatValues(other, 1), undefined);
  first.sets[1].customMode = 'drop';
  assert.equal(repeatValues(first, 1), undefined);
  first.sets[1].customMode = 'standard';
  first.sets[1].unit = 'lb';
  assert.equal(repeatValues(first, 1), undefined);
});

test('defer and repeat preserve an explicit back-off decision and never repeat a top set into a back-off', () => {
  const owner = profile({ currentWeek: 7 });
  const draft = createWorkoutSession(owner, getDayPrescription(7, 1, owner), 1_000);
  const { slotId, sets } = draft.exercises[0];
  const pending = logSet(draft, slotId, sets[0].setId, sets[0].prescribedReps - 1, 170, 0, 1_100);
  const next = workoutFlow(pending, undefined, [slotId]);
  assert.notEqual(next.current?.exercise.slotId, slotId);
  assert.equal(workoutFlow(pending, slotId, next.waiting).current?.decision, true);
  assert.equal(repeatValues(pending.exercises[0], 1), undefined);
  const chosen = chooseBackoffLoad(pending, slotId, 120, 1_200);
  assert.equal(repeatValues(chosen.exercises[0], 1), undefined);
  const logged = logSet(chosen, slotId, sets[1].setId, 5, 122.5, 0, 1_300);
  assert.deepEqual(repeatValues(logged.exercises[0], 2), { load: 122.5, reps: 5 });
});
