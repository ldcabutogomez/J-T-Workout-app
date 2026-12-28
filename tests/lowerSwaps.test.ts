import assert from 'node:assert/strict';
import test from 'node:test';
import { addExtraExercise, createWorkoutSession, finalizeSession, logSet, swapExercise } from '../src/engine/sessionEngine';
import { lastLoggedFor } from '../src/engine/suggestions';
import { getDayPrescription, getWorkoutSwapOptions, PRESCRIPTION_DATASET } from '../src/program/prescriptions';
import { prescriptionSummary } from '../src/program/prescriptionSummary';
import { getSwapOptions, lowerSwapId, swapKey } from '../src/program/swapOptions';
import { StorageService } from '../src/storage/db';
import { BACKUP_APP, SCHEMA_VERSION } from '../src/storage/schema';
import { completeSession, profile } from './helpers';

const ids = ['hip-thrust', 'romanian-deadlift'] as const;
const lower = (day: number) => day === 1 || day === 3;

test('all 24 lower days offer both movements before and during every live slot, including tests', () => {
  const base = profile();
  let days = 0;
  let manual = 0;
  let regular = 0;
  for (const day of PRESCRIPTION_DATASET) {
    if (lower(day.dayNumber)) days++;
    const session = createWorkoutSession(base, day, 100);
    for (const [index, slot] of day.exercises.entries()) {
      const row = session.exercises[index];
      const before = getWorkoutSwapOptions(day.week, day.dayNumber, slot, day.exercises.filter(e => e !== slot));
      const picker = getWorkoutSwapOptions(day.week, day.dayNumber, row, session.exercises.filter(e => e !== row));
      assert.deepEqual(picker, before);
      const standard = getSwapOptions(slot, day.exercises.filter(e => e !== slot));
      if (!lower(day.dayNumber) || slot.setCount === 0) {
        assert.deepEqual(picker, standard);
        continue;
      }
      for (const id of ids) {
        const matching = picker!.alternatives.filter(item => item.id === id);
        assert.equal(matching.length, 1, `W${day.week} ${slot.slotId} ${id}`);
        const [option] = matching;
        assert.ok(!option.disabledReason);
        if (option.fit !== 'different') {
          assert.equal(id, 'romanian-deadlift');
          assert.deepEqual(option, standard?.alternatives.find(item => item.id === id));
          regular++;
          continue;
        }
        manual++;
        const key = swapKey(slot.slotId, slot.exerciseId);
        const preference = 'lower:' + id;
        assert.equal(lowerSwapId(preference), id);
        const p = profile({ exerciseSwaps: { [key]: preference } });
        const prescription = getDayPrescription(day.week, day.dayNumber, p);
        const choice = prescription.exercises[index];
        const logged = swapExercise(session, slot.slotId, p);
        const fresh = createWorkoutSession(p, prescription, 100);
        assert.deepEqual(logged.exercises, fresh.exercises);
        assert.deepEqual(logged.prescriptionSnapshot, fresh.prescriptionSnapshot);
        assert.equal(logged.settingsSnapshot.exerciseSwaps?.[key], preference);
        assert.equal(choice.exerciseId, id);
        assert.equal(choice.status, 'work');
        assert.equal(choice.setCount, slot.setCount);
        assert.equal(choice.loadBasis?.kind, 'user_selected');
        assert.equal(choice.percentage, undefined);
        assert.equal(choice.trainingMaxBlock, undefined);
        assert.equal(choice.ambiguity, undefined);
        assert.ok(choice.repTarget! >= option.reps!.min && choice.repTarget! <= option.reps!.max);
        assert.equal(option.schemeSummary, `${slot.setCount} × ${choice.repTarget} straight sets`);
        assert.match(prescriptionSummary(choice, p).join(' '), /straight sets · choose your load/);
        assert.ok(choice.prescribedSets.every(s => s.type === 'straight' && !s.percentage && !s.suggestFrom && !s.isAmrap));
        const movement = logged.exercises[index];
        assert.ok(movement.sets.every(s => s.load === null && !s.completed));
        const changed = getWorkoutSwapOptions(day.week, day.dayNumber, movement, logged.exercises.filter(e => e !== movement));
        assert.equal(changed?.selectedId, id);
        assert.deepEqual(changed?.alternatives, picker?.alternatives);
        const reverted = swapExercise(logged, slot.slotId, base);
        assert.deepEqual(reverted.prescriptionSnapshot, session.prescriptionSnapshot);
        assert.deepEqual(reverted.exercises, session.exercises);
      }
    }
  }
  assert.equal(days, 24);
  assert.equal(regular, 4);
  assert.equal(manual, 302);
});

test('only explicit lower-day choices apply, including to renamed slots, with no implicit legacy switch', () => {
  const slotId = 'd1-t3b';
  const key = swapKey(slotId, 'leg-curl');
  const stale = getDayPrescription(1, 1, profile({ exerciseSwaps: { [key]: 'hip-thrust' } }));
  assert.equal(stale.exercises.find(e => e.slotId === slotId)?.swapReview?.reason, 'ineligible');
  const upper = getDayPrescription(1, 2, profile({ exerciseSwaps: { 'd2-t1-primary::bench-press': 'lower:romanian-deadlift' } }));
  assert.equal(upper.exercises[0].exerciseId, 'bench-press');
  assert.equal(upper.exercises[0].swapReview?.reason, 'ineligible');
  const p = profile({ exerciseCustomizations: { [slotId]: 'My hamstring sets' } });
  const session = createWorkoutSession(p, getDayPrescription(1, 1, p));
  const selected = { ...p, exerciseSwaps: { [swapKey(slotId, 'custom-my-hamstring-sets')]: 'lower:hip-thrust' } };
  const swapped = swapExercise(session, slotId, selected);
  assert.equal(swapped.exercises.find(e => e.slotId === slotId)?.exerciseId, 'hip-thrust');
  assert.deepEqual(swapped.prescriptionSnapshot, getDayPrescription(1, 1, selected));
  assert.deepEqual(swapExercise(swapped, slotId, p).exercises, session.exercises);
});

test('an existing extra or a conflicting pair prevents duplicates, and completed manual sets stay locked', () => {
  const initial = createWorkoutSession(profile(), getDayPrescription(1, 1));
  const slotId = 'd1-t1-primary';
  const p = profile({ exerciseSwaps: { 'd1-t1-primary::back-squat': 'lower:romanian-deadlift' } });
  const withRdl = addExtraExercise(initial, 'RDLs');
  const picker = getWorkoutSwapOptions(1, 1, withRdl.exercises[0], withRdl.exercises.slice(1));
  assert.match(picker?.alternatives.find(item => item.id === 'romanian-deadlift')?.disabledReason ?? '', /already/);
  assert.throws(() => swapExercise(withRdl, slotId, p), /already/);
  const pair = getDayPrescription(1, 1, { ...p, exerciseSwaps: { ...p.exerciseSwaps, 'd1-t3b::leg-curl': 'lower:romanian-deadlift' } });
  assert.equal(pair.exercises.filter(e => e.exerciseId === 'romanian-deadlift').length, 1);
  assert.equal(pair.exercises.find(e => e.slotId === 'd1-t3b')?.swapReview?.reason, 'duplicate');
  let live = swapExercise(initial, slotId, p);
  for (const [i, load] of [90, 95, 100].entries()) live = logSet(live, slotId, live.exercises[0].sets[i].setId, i === 2 ? 0 : 8, load, 2);
  assert.throws(() => swapExercise(live, slotId, profile()), /Completed sets/);
  const history = [finalizeSession(live)];
  assert.equal(lastLoggedFor('romanian-deadlift', history, 'barbell_total')?.load, 95);
  assert.equal(lastLoggedFor('romanian-deadlift', history, 'per_dumbbell'), null);
  assert.equal(lastLoggedFor('back-squat', history), null);
});

test('reverting a renamed original cannot restore an RDL alias into a slot occupied by another RDL', () => {
  const slotId = 'd1-t3b';
  const p = profile({
    exerciseCustomizations: { [slotId]: 'RDLs' },
    exerciseSwaps: { [swapKey(slotId, 'custom-rdls')]: 'lower:hip-thrust' },
  });
  const session = createWorkoutSession(p, getDayPrescription(1, 1, p));
  const both = swapExercise(session, 'd1-t1-primary', {
    ...p, exerciseSwaps: { ...p.exerciseSwaps, 'd1-t1-primary::back-squat': 'lower:romanian-deadlift' },
  });
  const selected = both.exercises.find(e => e.slotId === slotId)!;
  const picker = getWorkoutSwapOptions(1, 1, selected, both.exercises.filter(e => e !== selected));
  assert.match(picker?.originalDisabledReason ?? '', /already/);
  assert.throws(() => swapExercise(both, slotId, { ...p, exerciseSwaps: {} }), /already/);
});

test('tagged preferences, both manual movements and a history edit round-trip through clean backup stores', async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  const owner = profile({ exerciseSwaps: {
    'd1-t1-primary::back-squat': 'lower:hip-thrust',
    'd3-t1-primary::back-squat': 'lower:romanian-deadlift',
    'd3-t1-primary::deadlift': 'lower:romanian-deadlift',
  } });
  const sessions = Array.from({ length: 24 }, (_, index) =>
    completeSession(owner, Math.floor(index / 2) + 1, index % 2 ? 3 : 1, index * 10 + 100));
  const original = sessions.at(-1)!;
  const row = original.exercises[0];
  const draft = logSet({ ...original, status: 'active', isEditingCompleted: true }, row.slotId, row.sets[0].setId, 9, 87.5, 2);
  const input = {
    app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: 1000,
    profiles: [owner], sessions, activeSessions: [draft], runs: [],
  };
  const from = new StorageService('from', 'from');
  const existing = await from.importBackup(JSON.stringify(input));
  assert.ok(existing.success, existing.message);
  const to = new StorageService('to', 'to');
  const result = await to.importBackup(await from.exportBackup());
  assert.ok(result.success, result.message);
  assert.deepEqual((await to.getProfiles())[0].exerciseSwaps, owner.exerciseSwaps);
  const restored = JSON.parse(await to.exportBackup());
  assert.deepEqual(restored.sessions, JSON.parse(JSON.stringify(sessions)));
  assert.deepEqual(restored.activeSessions, JSON.parse(JSON.stringify([draft])));
  assert.equal(restored.sessions.length, 24);
  assert.equal(restored.activeSessions[0].exercises[0].sets[0].load, 87.5);
});
