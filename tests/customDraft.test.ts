import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';
import { isVerifiedCycleComplete } from '../src/engine/encouragement';
import { doneSlots, positionAfter } from '../src/engine/schedule';
import { addExtraSet, finalizeSession, logSet, removeExtraExercise, removeExtraSet } from '../src/engine/sessionEngine';
import { sessionCredit } from '../src/engine/sessionValidity';
import { StorageService } from '../src/storage/db';
import type { CustomWorkoutTemplate, WorkoutSession } from '../src/types';
import { completeSession, profile } from './helpers';

const template: CustomWorkoutTemplate = {
  id: 'template-1', name: 'Test circuit', createdAt: 100, updatedAt: 100,
  exercises: [{
    id: 'row-1', exerciseId: 'back-squat', name: 'Back Squat', sets: [
      { id: 'warm', mode: 'standard', reps: 5 },
      { id: 'effort', mode: 'failure', reps: 0 },
      { id: 'lighter', mode: 'drop', reps: 8, stages: 3 },
    ],
  }],
};
const lifter = profile({
  currentWeek: 7, currentDay: 3, cycleId: 'c2', customWorkoutTemplates: [template],
  schedule: { anchor: '2026-01-05', days: [0, 1, 3, 4], moves: { W7D3: '2026-02-18' } },
});
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => store.get(key) ?? null, removeItem: (key: string) => store.delete(key),
  setItem: (key: string, value: string) => store.set(key, value),
} });

test('a custom draft survives each log, restart, backup restore and finish without changing J&T', async () => {
  const open = () => new StorageService('custom', 'custom');
  let db = open();
  await db.saveProfile(lifter);
  const before = await db.getProfiles();
  let draft = createCustomWorkoutSession(lifter, template, 200);
  await db.saveActiveSession(draft, null);
  const { slotId } = draft.exercises[0];
  const expanded = addExtraSet(draft, slotId, 201);
  const ids = expanded.exercises[0].sets.map(set => set.setId);
  assert.equal(new Set(ids).size, 6);
  await db.saveActiveSession(expanded, draft);
  draft = expanded;
  for (const [i, id] of ids.entries()) {
    const logged = logSet(draft, slotId, id, i + 5, 120 - 5 * i, i === 1 ? 0 : 2, 202 + i);
    await db.saveActiveSession(logged, draft);
    db = open();
    draft = (await db.getActiveSession(lifter.id))!;
    assert.deepEqual(draft, JSON.parse(JSON.stringify(logged)));
    if (i === 2) {
      const restored = new StorageService('copy', 'copy');
      assert.equal((await restored.importBackup(await db.exportBackup())).success, true);
      assert.deepEqual(await restored.getActiveSession(lifter.id), draft);
    }
  }
  const completed = finalizeSession(draft, 300);
  const result = await db.completeAndAdvance(completed, lifter, positionAfter([], completed), draft);
  assert.equal(result.advanced, false);
  assert.equal(result.session.status, 'completed');
  assert.equal(sessionCredit(result.session), 1);
  assert.equal(await open().getActiveSession(lifter.id), null);
  assert.deepEqual(await open().getProfiles(), before);
  const history = await open().getSessionHistory(lifter.id);
  assert.deepEqual(history, JSON.parse(JSON.stringify([completed])));
  assert.equal(doneSlots(history).size, 0);
  const restored = new StorageService('finished', 'finished');
  assert.equal((await restored.importBackup(await open().exportBackup())).success, true);
  assert.deepEqual(await restored.getSessionHistory(lifter.id), history);
});

test('invalid custom slots and sets cannot replace a valid active draft', async () => {
  const db = new StorageService('invalid', 'invalid');
  await db.saveProfile(lifter);
  const draft = createCustomWorkoutSession(lifter, template, 200);
  await db.saveActiveSession(draft, null);
  for (const invalidate of [
    (s: WorkoutSession) => { s.exercises[0].slotId = 'custom-0-row-1'; },
    (s: WorkoutSession) => { s.exercises[0].sets[0].type = 'rm_target'; },
    (s: WorkoutSession) => { s.exercises[0].sets[0].load = -5; },
    (s: WorkoutSession) => { s.exercises[0].sets[1].setId = s.exercises[0].sets[0].setId; },
  ]) {
    const broken = structuredClone(draft);
    invalidate(broken);
    await assert.rejects(db.saveActiveSession(broken, draft), /malformed/);
  }
  assert.deepEqual(await db.getActiveSession(lifter.id), JSON.parse(JSON.stringify(draft)));
});

test('custom workouts cannot become empty and claim a completion', () => {
  const draft = createCustomWorkoutSession(lifter, template, 200);
  const { slotId, sets } = draft.exercises[0];
  const single = sets.slice(1).reduce((row, set) => removeExtraSet(row, slotId, set.setId), draft);
  assert.throws(() => removeExtraExercise(single, slotId), /another exercise/);
  assert.throws(() => removeExtraSet(single, slotId, sets[0].setId), /one set/);
  assert.throws(() => createCustomWorkoutSession(lifter, { ...template, exercises: [{ ...template.exercises[0], sets: [] }] }), /one set/);
  assert.throws(() => finalizeSession({ ...single, exercises: [] }), /Add an exercise/);
});

test('a custom session cannot fill the missing W1D1 slot or hide the real cycle completion', () => {
  const draft = createCustomWorkoutSession(lifter, template, 200);
  const { slotId, sets } = draft.exercises[0];
  const custom = finalizeSession(sets.reduce((row, set) => logSet(row, slotId, set.setId, 8, 100, 2), draft));
  const [first, ...others] = Array.from({ length: 48 }, (_, index) =>
    completeSession(lifter, 1 + Math.floor(index / 4), 1 + index % 4, 1_000 + index * 100));
  assert.equal(isVerifiedCycleComplete(custom, others), false);
  assert.equal(isVerifiedCycleComplete(others[0], [...others.slice(1), custom]), false);
  assert.equal(isVerifiedCycleComplete(first, [...others, custom]), true);
  assert.deepEqual(positionAfter(others, custom), { currentWeek: 1, currentDay: 1, cycleCompleted: false });
});

test('partial custom logging cannot reopen a closed cycle or drop another lifter’s draft', async () => {
  const db = new StorageService('closed', 'closed');
  const closed = { ...lifter, currentWeek: 12, currentDay: 4, cycleCompleted: true };
  const other = profile({ id: 'other' });
  await db.saveProfile(closed);
  await db.saveProfile(other);
  const otherDraft = createCustomWorkoutSession(other, template, 200);
  await db.saveActiveSession(otherDraft, null);
  const originalProfiles = await db.getProfiles();
  const draft = createCustomWorkoutSession(closed, template, 200);
  await db.saveActiveSession(draft, null);
  const { slotId, sets } = draft.exercises[0];
  const logged = logSet(draft, slotId, sets[0].setId, 5, 105, 1, 201);
  await db.saveActiveSession(logged, draft);
  const partial = finalizeSession(logged, 202);
  const saved = await db.completeAndAdvance(partial, closed, positionAfter([], partial), logged);
  assert.equal(saved.advanced, false);
  assert.equal(saved.profile.cycleCompleted, true);
  assert.equal(saved.session.status, 'partial');
  assert.equal(sessionCredit(saved.session), 1 / 5);
  assert.deepEqual(await db.getProfiles(), originalProfiles);
  assert.deepEqual(await db.getActiveSession(other.id), JSON.parse(JSON.stringify(otherDraft)));
  assert.equal(await db.getActiveSession(closed.id), null);
});
