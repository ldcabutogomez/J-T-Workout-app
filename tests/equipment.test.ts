import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanEquipment, emptyEquipment, exerciseSetup, gymFor, lastSetWeight,
  standardPlates, stepWeight, updateSetup, type GymProfile,
} from '../src/engine/equipment';
import { planPlates, changesPerSide } from '../src/engine/plateChanges';
import { movementHistory } from '../src/engine/movementHistory';
import { BACKUP_APP, migrateBackup, sanitizeProfile, SCHEMA_VERSION } from '../src/storage/schema';
import { completeSession, profile } from './helpers';

const home: GymProfile = {
  id: 'a', name: 'Home', unit: 'lb', bars: [{ name: 'Default', weight: 45 }, { name: 'Trap', weight: 65 }],
  plates: [{ plate: 45, pairs: 2 }, { plate: 5, pairs: 1 }], dumbbellStep: 2.5,
  machines: [{ name: 'Leg curl', weights: [15, 30, 55, 60] }],
};
const gym = { ...home, id: 'b', name: 'Other' };
const prefs = { ...emptyEquipment(), gyms: [home, gym], active: { lb: home.id } };

test('equipment follows the selected gym, movement, notation and unit across a backup', () => {
  const movement = { exerciseId: 'leg-curl', loadNotation: 'machine_stack' as const };
  const { selected } = exerciseSetup(prefs, movement, 'lb');
  const next = updateSetup(prefs, { ...selected, setup: 'Seat 6', note: 'Grip', machine: 'Leg curl' })!;
  assert.equal(prefs.notes.length, 0);
  const user = profile({ equipment: next });
  const restored = migrateBackup(JSON.parse(JSON.stringify({
    version: SCHEMA_VERSION, app: BACKUP_APP, timestamp: 10, profiles: [user], activeSessions: [], runs: [], sessions: [],
  })));
  assert.ok(restored.ok && Array.isArray(restored.value.profiles));
  const result = restored.value.profiles[0].equipment;
  assert.deepEqual(result, next);
  assert.equal(exerciseSetup(result, movement, 'lb').selected.setup, 'Seat 6');
  assert.deepEqual(exerciseSetup(result, movement, 'lb').machine?.weights, [15, 30, 55, 60]);
  assert.equal(exerciseSetup(result, { ...movement, loadNotation: 'cable_stack' }, 'lb').selected.note, '');
  assert.equal(exerciseSetup(result, { ...movement, exerciseId: 'other' }, 'lb').selected.note, '');
  assert.equal(exerciseSetup({ ...result, active: { lb: gym.id } }, movement, 'lb').selected.note, '');
  assert.equal(exerciseSetup(result, movement, 'kg').selected.setup, '');
  assert.equal(gymFor(result, 'kg'), undefined);
  assert.equal(exerciseSetup(profile().equipment, movement, 'lb').selected.note, '');
  assert.deepEqual(cleanEquipment({ ...result, gyms: [gym] })!.notes, []);
});

test('invalid or duplicated inventory, bar, machine and gym data cannot supply recommendations', () => {
  for (const bad of [
    { plates: [{ plate: 0, pairs: 1 }] }, { plates: [{ plate: 5, pairs: -2 }] }, { plates: [...home.plates, home.plates[0]] },
    { bars: [] }, { bars: [{ name: 'Bar', weight: '55' }] }, { machines: [{ name: 'Stack', weights: [10, 10] }] },
    { dumbbellStep: Infinity }, { unit: 'kg ' },
  ]) assert.equal(cleanEquipment({ ...prefs, gyms: [{ ...home, ...bad }] }), undefined);
  assert.equal(cleanEquipment({ ...prefs, gyms: [gym, gym] }), undefined);
  assert.equal(cleanEquipment({ ...prefs, notes: [{ setup: 'unscoped' }] }), undefined);
  assert.equal(sanitizeProfile({ ...profile(), equipment: { unsafe: true } }).equipment, undefined);
  assert.deepEqual(cleanEquipment({ ...prefs, extra: 'ignore' }), prefs);
});

test('steppers follow saved settings and allow unusual handwritten loads without forced rounding', () => {
  const weights = home.machines[0].weights;
  assert.equal(stepWeight('', 1, 5, weights), 15);
  assert.equal(stepWeight(31, 1, 5, weights), 55);
  assert.equal(stepWeight(55, -1, 5, weights), 30);
  assert.equal(stepWeight(60, 1, 5, weights), 60);
  assert.equal(stepWeight(0, -1, 5, weights), 0);
  assert.equal(stepWeight(15, 1, home.dumbbellStep), 17.5);
  assert.equal(stepWeight(5, -1, 10), 0);
});

test('balanced limited inventory finds non-greedy solutions and refuses impossible changes', () => {
  assert.deepEqual(planPlates(85, 45, [{ plate: 15, pairs: 2 }, { plate: 10, pairs: 2 }]),
    { total: 85, exact: true, stack: [{ plate: 10, countPerSide: 2 }] });
  assert.equal(planPlates(40, 45, home.plates), null);
  assert.equal(planPlates(Infinity, 45, home.plates), null);
  assert.equal(planPlates(50, 45, [])?.exact, false);
  assert.equal(planPlates(260, 45, home.plates)?.total, 235);
  assert.equal(planPlates(22.5, 20, standardPlates('kg'))?.exact, true);
  const from = planPlates(225, 45, home.plates)!;
  const to = planPlates(235, 45, home.plates)!;
  assert.deepEqual(changesPerSide(from.stack, to.stack), { remove: [], add: [5] });
  assert.deepEqual(changesPerSide(to.stack, from.stack), { remove: [5], add: [] });
  assert.deepEqual(changesPerSide(to.stack, [{ plate: 45, countPerSide: 1 }, { plate: 5, countPerSide: 1 }]),
    { remove: [5, 45], add: [5] });
});

test('limited plate search agrees with exhaustive enumeration including fractional pairs', () => {
  const stock = [{ plate: 1.25, pairs: 4 }, { plate: 0.5, pairs: 2 }, { plate: 0.3, pairs: 3 }];
  const all: { ticks: number; count: number }[] = [];
  for (let a = 0; a <= 4; a++) for (let b = 0; b <= 2; b++) for (let c = 0; c <= 3; c++)
    all.push({ ticks: 200 + 25 * a + 10 * b + 6 * c, count: a + b + c });
  all.sort((a, b) => b.ticks - a.ticks || a.count - b.count);
  for (let target = 200; target < 380; target++) {
    const best = all.find(row => row.ticks <= target)!;
    const plan = planPlates(target / 10, 20, stock)!;
    assert.equal(plan.total, best.ticks / 10);
    assert.equal(plan.exact, target === best.ticks);
    assert.equal(plan.stack.reduce((sum, row) => sum + row.countPerSide, 0), best.count);
    assert.equal(Math.round(plan.stack.reduce((sum, row) => sum + row.plate * row.countPerSide * 2, 20) * 10), best.ticks);
    for (const plate of plan.stack) assert.ok(plate.countPerSide <= stock.find(s => s.plate === plate.plate)!.pairs);
  }
});

test('history combines matching repeated slots, filters foreign data, and counts only successful records', () => {
  const now = Date.parse('2026-12-28T09:00:00Z');
  const session = (ago: number, load: number) => {
    const workout = completeSession(profile(), 1, 1, now - ago * 86400000);
    const top = workout.exercises[0];
    top.sets = [{ ...top.sets[0], load, actualReps: 10, rir: 1 }];
    top.userNote = 'Cue';
    return workout;
  };
  const oldest = session(41, 250);
  const first = session(20, 200);
  const latest = session(3, 225);
  latest.exercises.push({ ...latest.exercises[0], slotId: 'repeat', sets: [
    { ...latest.exercises[0].sets[0], load: 260, actualReps: 0 },
  ] });
  const metric = session(7, 555);
  metric.exercises[0].sets[0].unit = 'kg';
  const other = session(4, 777);
  other.exercises[0].loadNotation = 'machine_stack';
  const omit = session(5, 999);
  const days = [oldest, latest, first, latest, metric, other, omit, { ...session(2, 777), profileId: 'other' },
    { ...session(8, 999), isDemo: true }, { ...session(10, 999), isSkipped: true }, session(-1, 999)];
  const before = structuredClone(days);
  const result = movementHistory(days, latest.profileId, latest.exercises[0], 'lb', omit.sessionId, now);
  assert.equal(result.days.length, 3);
  assert.equal(result.days[0].sets.length, 2);
  assert.equal(result.days[0].top?.load, 225);
  assert.equal(result.days[0].top?.rir, 1);
  assert.equal(result.best?.load, 250);
  assert.deepEqual(result.trend, { measure: 'load', value: 12.5, at: 10 });
  assert.deepEqual(days, before);
  latest.exercises[0].sets[0].actualReps = 3;
  assert.equal(movementHistory([first, latest], latest.profileId, latest.exercises[0], 'lb', undefined, now).trend, undefined);
  assert.equal(lastSetWeight(latest.exercises[0], 'lb'), 225);
  assert.equal(lastSetWeight(latest.exercises[0], 'kg'), undefined);
});
