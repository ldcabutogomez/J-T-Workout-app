import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkoutSession, configureAccessory, finalizeSession, logSet, makeSkippedSession } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import { EQUIPMENT, LOWER_IDS, updatePlans, validAccessoryPlans, type AccessoryPlan } from '../src/program/lowerAccessories';
import { programExercises } from '../src/engine/extras';
import { doneSlots } from '../src/engine/schedule';
import { sessionCredit } from '../src/engine/sessionValidity';
import { StorageService } from '../src/storage/db';
import { profile, completeSession } from './helpers';

const all = LOWER_IDS.flatMap(exerciseId => ([1, 3] as const).map(day => ({
  exerciseId, day, sets: 3, reps: 9, unit: 'lb' as const, notation: EQUIPMENT[exerciseId][0], load: null,
})));
const alice = profile({ lowerAccessories: all });
const bob = profile({ id: 'b', unit: 'kg', equipmentIncrement: 2.5 });
const extra = (e: { isExtra?: boolean }) => e.isExtra;

for (let week = 1; week <= 12; week++) {
  for (const day of [1, 3] as const) {
    test('W' + week + 'D' + day + ' three optional accessories keep the original work, sequence and credit', () => {
      const prescription = getDayPrescription(week, day, profile());
      const original = createWorkoutSession(profile(), prescription, 100);
      const recurring = createWorkoutSession(alice, getDayPrescription(week, day, alice), 100);
      const single = all.filter(p => p.day === day).reduce((s, plan) => configureAccessory(s, plan, [], 100), original);
      assert.deepEqual(recurring, single);
      assert.deepEqual(recurring.prescriptionSnapshot, original.prescriptionSnapshot);
      assert.deepEqual(recurring.settingsSnapshot, original.settingsSnapshot);
      assert.deepEqual(programExercises(recurring), original.exercises);
      assert.deepEqual(recurring.exercises.filter(extra).map(e => e.exerciseId), LOWER_IDS);
      assert.ok(recurring.exercises.filter(extra).every(e => e.sets.length === 3 && e.sets.every(s => s.load === null)));
      let logged = recurring;
      for (const e of original.exercises) for (const s of e.sets) logged = logSet(logged, e.slotId, s.setId, s.prescribedReps, s.load ?? 100, 2, 110);
      const done = finalizeSession(logged, 150);
      assert.equal(done.status, 'completed');
      assert.equal(sessionCredit(done), 1);
      assert.equal(done.exercises.filter(extra).length, 0);
      assert.equal(makeSkippedSession(alice, prescription).exercises.filter(extra).length, 0);
      assert.equal(createWorkoutSession(bob, getDayPrescription(week, day, bob)).exercises.filter(extra).length, 0);
      assert.equal(createWorkoutSession(alice, getDayPrescription(week, day + 1, alice)).exercises.filter(extra).length, 0);
    });
  }
}

test('day-specific preference lifecycle, unit-tagged targets, no duplication of a replacement or loss of a logged set', () => {
  const plan: AccessoryPlan = { ...all[0], load: 50 };
  const saved = updatePlans([], { action: 'save', scope: 'both', plan });
  const one = updatePlans(saved, { action: 'stop', day: 3, exerciseId: plan.exerciseId });
  assert.deepEqual(one, [plan]);
  assert.equal(updatePlans(one, { action: 'save', scope: 'once', plan }), one);
  assert.ok(!validAccessoryPlans([...saved, plan]));
  const p = { ...bob, lowerAccessories: one };
  assert.equal(createWorkoutSession(p, getDayPrescription(2, 3, p)).exercises.filter(extra).length, 0);
  const prescription = getDayPrescription(2, 1, p);
  const draft = createWorkoutSession(p, prescription, 10);
  const movement = draft.exercises.at(-1)!;
  assert.equal(movement.sets[0].load, 22.68);
  assert.equal(one[0].load, 50);
  const logged = logSet(draft, movement.slotId, movement.sets[0].setId, 10, 21, 2, 20);
  assert.throws(() => configureAccessory(logged, plan, []), /Logged/);
  const prior = finalizeSession(logged, 30);
  const history = [prior];
  const old = JSON.stringify(history);
  const auto = createWorkoutSession({ ...p, lowerAccessories: all }, prescription, 40, false, history);
  assert.equal(auto.exercises.filter(extra)[0].sets[0].load, 21);
  assert.equal(createWorkoutSession(alice, prescription, 40, false, history).exercises.filter(extra)[0].sets[0].load, null);
  assert.equal(JSON.stringify(history), old);
  const reordered = { ...prior, exercises: [prior.exercises.at(-1)!, ...programExercises(prior)] };
  assert.equal(doneSlots([reordered]).get('W2D1')?.lift, prescription.exercises[0].exerciseName);
  const slot = prescription.exercises.find(e => e.exerciseName === 'Single Leg Press')!;
  const swapped = { ...p, exerciseSwaps: { [slot.slotId + '::' + slot.exerciseId]: plan.exerciseId } };
  const restored = createWorkoutSession(swapped, getDayPrescription(2, 1, swapped));
  assert.equal(restored.exercises.filter(e => e.exerciseId === plan.exerciseId).length, 1);
  assert.equal(restored.exercises.filter(extra).length, 0);
});

test('accessory preferences and drafts survive backup, legacy restores opt out and failed imports preserve local records', async () => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: (key: string) => store.get(key) ?? null, removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => store.set(key, value),
  }, configurable: true });
  const db = new StorageService('plans', 'plans');
  await db.saveProfile(profile());
  await db.saveProfile(bob);
  await db.completeAndAdvance(completeSession(bob), bob);
  const draft = createWorkoutSession(alice, getDayPrescription(1, 1, alice));
  await db.saveAccessories(profile(), all, null, draft);
  await assert.rejects(db.saveAccessories(profile(), [], null, null), /changed/);
  const backup = JSON.parse(await db.exportBackup());
  const target = new StorageService('plans-copy', 'plans-copy');
  assert.equal((await target.importBackup(JSON.stringify(backup))).success, true);
  assert.deepEqual((await target.getProfiles())[0].lowerAccessories, all);
  assert.deepEqual(await target.getActiveSession(alice.id), JSON.parse(JSON.stringify(draft)));
  assert.equal((await target.getProfiles())[1].lowerAccessories, undefined);
  const damaged = structuredClone(backup);
  damaged.profiles[0].lowerAccessories[0].load = -1;
  assert.equal((await target.importBackup(JSON.stringify(damaged), 'replace-all')).success, false);
  assert.deepEqual((await target.getProfiles())[0].lowerAccessories, all);
  assert.deepEqual(JSON.parse(await target.exportBackup()).sessions, backup.sessions);
  const wrongEquipment = structuredClone(backup);
  wrongEquipment.activeSessions[0].exercises.at(-1).loadNotation = 'unknown-setting';
  assert.equal((await target.importBackup(JSON.stringify(wrongEquipment), 'replace-all')).success, false);
  assert.deepEqual((await target.getProfiles())[0].lowerAccessories, all);
  delete backup.profiles[0].lowerAccessories;
  backup.activeSessions = [];
  for (const version of [2, 3, 4, 5, 6]) {
    assert.equal((await target.importBackup(JSON.stringify({ ...backup, version }), 'replace-all')).success, true);
    assert.equal((await target.getProfiles())[0].lowerAccessories, undefined);
    assert.deepEqual(JSON.parse(await target.exportBackup()).sessions, backup.sessions);
  }
});
