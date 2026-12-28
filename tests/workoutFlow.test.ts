import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';
import {
  addExtraExercise, addExtraSet, allRequiredSetsLogged, chooseBackoffLoad, createWorkoutSession, logSet, undoSet,
} from '../src/engine/sessionEngine';
import { workoutFlow } from '../src/engine/workoutFlow';
import { getDayPrescription } from '../src/program/prescriptions';
import type { LoggedSet, WorkoutSession } from '../src/types';
import { profile } from './helpers';

function start(week: number, day: number, unit: 'lb' | 'kg' = 'lb') {
  const lifter = profile({ unit, currentWeek: week, currentDay: day });
  return createWorkoutSession(lifter, getDayPrescription(week, day, lifter), 1_000);
}

function log(session: WorkoutSession, slotId: string, set: LoggedSet) {
  return logSet(session, slotId, set.setId, set.prescribedReps, set.load ?? 75, 2, session.updatedTime + 1);
}

for (const unit of ['lb', 'kg'] as const) {
  test(unit + ' flow visits every prescribed set once across 48 workouts, bypassing rest and omitted slots', () => {
    for (let week = 1; week <= 12; week++) for (let day = 1; day <= 4; day++) {
      let session = start(week, day, unit);
      const order = session.exercises.flatMap(row => row.sets.map(set => [row.slotId, set.setId]));
      assert.ok(order.length > 0);
      for (const [index, target] of order.entries()) {
        const { current, following, requiredDone } = workoutFlow(session);
        const label = 'W' + week + 'D' + day + ' set ' + (index + 1);
        assert.ok(current && !current.decision && !current.set.completed && !requiredDone, label);
        assert.deepEqual([current.exercise.slotId, current.set.setId], target, label);
        assert.deepEqual(following && [following.exercise.slotId, following.set.setId], order[index + 1], label);
        session = log(session, current.exercise.slotId, current.set);
      }
      const final = workoutFlow(session);
      assert.equal(final.requiredDone, true);
      assert.equal(final.current, undefined);
      assert.equal(final.following, undefined);
      assert.equal(allRequiredSetsLogged(session), true);
    }
  });
}

test('a manual jump stays on the chosen slot even with identical names, then returns to the first unfinished slot', () => {
  let session = start(1, 3);
  const [first, chosen] = session.exercises;
  assert.equal(first.exerciseName, chosen.exerciseName);
  const before = structuredClone(session);
  assert.equal(workoutFlow(session, 'removed-slot').current?.exercise.slotId, first.slotId);
  for (const [index, set] of chosen.sets.entries()) {
    const { current, following } = workoutFlow(session, chosen.slotId);
    assert.equal(current?.exercise.slotId, chosen.slotId);
    assert.equal(current?.set.setId, set.setId);
    assert.equal(following?.set.setId, (chosen.sets[index + 1] ?? first.sets[0]).setId);
    if (index === 0) assert.deepEqual(session, before, 'choosing a slot must not mutate the draft');
    session = log(session, chosen.slotId, set);
  }
  assert.equal(workoutFlow(session, chosen.slotId).current?.exercise.slotId, first.slotId);
  session = undoSet(session, chosen.slotId, chosen.sets[1].setId, 2_000);
  assert.equal(workoutFlow(session, chosen.slotId).current?.set.setId, chosen.sets[1].setId);
  assert.equal(workoutFlow(session).current?.exercise.slotId, first.slotId);
});

test('a missed Block 2 RM stops at the explicit load decision before logging back-offs', () => {
  const session = start(7, 1);
  const { slotId, sets } = session.exercises[0];
  const pending = logSet(session, slotId, sets[0].setId, sets[0].prescribedReps - 1, 170, 0, 1_100);
  const blocked = workoutFlow(pending);
  assert.equal(blocked.current?.decision, true);
  assert.equal(blocked.current?.set.setId, sets[1].setId);
  assert.equal(blocked.requiredDone, false);
  const chosen = workoutFlow(chooseBackoffLoad(pending, slotId, 125, 1_200));
  assert.equal(chosen.current?.decision, false);
  assert.equal(chosen.current?.set.setId, sets[1].setId);
  assert.equal(chosen.current?.set.load, 125);
  assert.equal(chosen.following?.set.setId, sets[2].setId);
});

test('correcting a missed RM only requires a load choice for unfinished back-offs', () => {
  let session = start(7, 1);
  for (const row of session.exercises) {
    for (const set of row.sets) session = log(session, row.slotId, set);
  }
  const { slotId, sets } = session.exercises[0];
  const [attempt, ...backoffs] = sets;
  assert.ok(backoffs.length > 1 && backoffs.every(set => set.type === 'backoff' && set.completed));
  const undone = undoSet(session, slotId, attempt.setId, 2_000);
  const correct = (draft: WorkoutSession) =>
    logSet(draft, slotId, attempt.setId, attempt.prescribedReps - 1, 170, 0, 2_200);

  const complete = correct(undone);
  assert.deepEqual(complete.exercises[0].sets.slice(1), backoffs);
  assert.ok(complete.exercises[0].rmMismatchWarning);
  assert.equal(complete.exercises[0].manualLoadDecisionPending, false);
  assert.equal(allRequiredSetsLogged(complete), true);
  assert.equal(workoutFlow(complete).requiredDone, true);
  assert.equal(workoutFlow(complete).current, undefined);

  const last = backoffs.at(-1)!;
  const partial = correct(undoSet(undone, slotId, last.setId, 2_100));
  assert.deepEqual(partial.exercises[0].sets.slice(1, -1), backoffs.slice(0, -1));
  assert.equal(allRequiredSetsLogged(partial), false);
  assert.equal(workoutFlow(partial).current?.set.setId, last.setId);
  assert.equal(workoutFlow(partial).current?.decision, true);
});

test('optional work can be selected explicitly but does not delay required completion', () => {
  let session = addExtraExercise(start(12, 1), 'Hip Thrust', [], 1_100);
  const extra = session.exercises.at(-1)!;
  session = addExtraSet(session, extra.slotId, 1_200);
  const first = session.exercises[0];
  session.exercises.unshift(session.exercises.pop()!);
  assert.equal(workoutFlow(session).current?.exercise.slotId, first.slotId);
  assert.equal(workoutFlow(session, extra.slotId).current?.exercise.slotId, extra.slotId);
  session = log(session, extra.slotId, extra.sets[0]);
  assert.equal(workoutFlow(session, extra.slotId).following?.exercise.slotId, first.slotId);
  session = log(session, first.slotId, first.sets[0]);
  const flow = workoutFlow(session);
  assert.equal(flow.requiredDone, true);
  assert.equal(flow.current?.exercise.slotId, extra.slotId);
  assert.equal(flow.following, undefined);
});

test('a custom workout keeps drop stages in sequence and requires its failure set for completion', () => {
  let session = createCustomWorkoutSession(profile(), {
    id: 'circuit', name: 'Arms', createdAt: 100, updatedAt: 100,
    exercises: [
      { id: 'a', exerciseId: 'curl', name: 'Curl', sets: [{ id: 'drop', mode: 'drop', reps: 8, stages: 3 }] },
      { id: 'b', exerciseId: 'dip', name: 'Dip', sets: [{ id: 'last', mode: 'failure', reps: 0 }] },
    ],
  }, 1_000);
  for (const stage of [0, 1, 2]) {
    const { current, following, requiredDone } = workoutFlow(session);
    assert.ok(current && !requiredDone);
    assert.equal(current.set.dropStage, stage);
    assert.equal(following?.set.customMode, stage === 2 ? 'failure' : 'drop');
    session = log(session, current.exercise.slotId, current.set);
  }
  const { current, requiredDone } = workoutFlow(session);
  assert.ok(current && !requiredDone);
  assert.equal(current.set.customMode, 'failure');
  session = logSet(session, current.exercise.slotId, current.set.setId, 8, 0, 0, 1_500);
  assert.equal(workoutFlow(session).requiredDone, true);
});
