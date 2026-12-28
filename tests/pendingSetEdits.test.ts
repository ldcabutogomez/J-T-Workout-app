import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { chooseBackoffLoad, configureAccessory, createWorkoutSession, logSet, removeExtraSet, undoSet } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import type { WorkoutSession } from '../src/types';
import {
  clearAllPendingSetEdits, clearPendingLoads, clearPendingSetEdits, hasPendingSetEdits, pendingEditAtRisk,
  pendingDecisionKey, pendingSetKey, readPendingSetEdit, reconcilePendingSetEdits, writePendingSetEdit,
} from '../src/lib/pendingSetEdits';
import { profile } from './helpers';

class PhoneStorage implements Storage {
  private data = new Map<string, string>();
  full = false;
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
  setItem(key: string, value: string) {
    if (this.full) throw new DOMException('Synthetic storage quota', 'QuotaExceededError');
    this.data.set(key, value);
  }
}

let phone: PhoneStorage;
beforeEach(() => {
  phone = new PhoneStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: phone });
  clearAllPendingSetEdits();
});

const lifter = profile();
const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), 1_000);
function key(session = draft, slot = 0, row = 0) {
  const exercise = session.exercises[slot];
  return pendingSetKey(session, exercise, exercise.sets[row]);
}

test('pending fields retain blanks and zeroes without changing logged data or following a different owner', () => {
  const before = structuredClone(draft);
  const input = { load: 0, reps: '' as const, rir: 0 };
  assert.equal(writePendingSetEdit(key(), input, draft), true);
  assert.deepEqual(readPendingSetEdit(key(structuredClone(draft))), input);
  assert.equal(hasPendingSetEdits(draft), true);
  assert.deepEqual(draft, before);
  assert.equal(readPendingSetEdit(key(draft, 0, 1)), null);
  for (const changes of [{ profileId: 'other' }, { startTime: 500 }, { sessionId: 'next' }, { isEditingCompleted: true }]) {
    const foreign = { ...draft, ...changes };
    assert.equal(hasPendingSetEdits(foreign), false);
    assert.equal(writePendingSetEdit(key(), { reps: 5 }, foreign), false);
    assert.equal(clearPendingSetEdits(foreign), true);
    assert.deepEqual(readPendingSetEdit(key()), input);
  }
  assert.equal(writePendingSetEdit(key(), null, draft), true);
  assert.equal(hasPendingSetEdits(draft), false);
});

test('a commit retires only logged edits, automatic back-off loads and reordering preserve pending overrides', () => {
  const top = draft.exercises[0];
  const followup = key(draft, 0, 1);
  writePendingSetEdit(key(), { load: 155 }, draft);
  writePendingSetEdit(followup, { load: '', reps: 4 }, draft);
  const saved = logSet(draft, top.slotId, top.sets[0].setId, top.sets[0].prescribedReps, 155, 1, 2_000);
  assert.notEqual(saved.exercises[0].sets[1].load, top.sets[1].load);
  assert.equal(key(saved), '');
  assert.equal(writePendingSetEdit(key(), { load: 210 }, saved), false);
  assert.equal(reconcilePendingSetEdits(saved), true);
  const undone = undoSet(saved, top.slotId, top.sets[0].setId, 3_000);
  assert.equal(readPendingSetEdit(key(undone)), null);
  saved.exercises.reverse();
  assert.equal(reconcilePendingSetEdits(saved), true);
  const moved = key(saved, saved.exercises.length - 1, 1);
  assert.deepEqual(readPendingSetEdit(moved), { load: '', reps: 4 });
  const manual = chooseBackoffLoad(saved, top.slotId, 120, 3_000);
  assert.equal(reconcilePendingSetEdits(manual, saved), true);
  assert.equal(hasPendingSetEdits(manual), true);
  assert.deepEqual(readPendingSetEdit(key(manual, manual.exercises.length - 1, 1)), { reps: 4 });
  assert.equal(readPendingSetEdit(moved), null);
});

test('a machine reset only drops weights, and movement, notation and unit changes never inherit pending inputs', () => {
  writePendingSetEdit(key(), { load: 75, reps: 14, rir: 2 }, draft);
  writePendingSetEdit(key(draft, 0, 1), { load: 50 }, draft);
  writePendingSetEdit(key(draft, 1), { load: 20 }, draft);
  assert.equal(clearPendingLoads(draft, draft.exercises[0].slotId), true);
  assert.deepEqual(readPendingSetEdit(key()), { reps: 14, rir: 2 });
  assert.equal(readPendingSetEdit(key(draft, 0, 1)), null);
  assert.deepEqual(readPendingSetEdit(key(draft, 1)), { load: 20 });
  const changed = structuredClone(draft);
  changed.exercises[0].sets[0].unit = 'kg';
  assert.equal(readPendingSetEdit(key(changed)), null);
  changed.exercises[0].sets[0].unit = 'lb';
  changed.exercises[0].loadNotation = 'machine_stack';
  assert.equal(readPendingSetEdit(key(changed)), null);
  changed.exercises[0].loadNotation = draft.exercises[0].loadNotation;
  changed.exercises[0].exerciseId = 'belted-squat';
  assert.equal(readPendingSetEdit(key(changed)), null);
  assert.equal(reconcilePendingSetEdits(changed), true);
  assert.equal(readPendingSetEdit(key()), null, 'swapping back cannot resurrect an abandoned input');
  assert.equal(clearPendingSetEdits(draft, draft.exercises[1].slotId), true);
  assert.equal(phone.length, 0);
});

test('optional work is counted for pending warnings, until the target changes or the set is removed', () => {
  const plan = { day: 1, exerciseId: 'hip-thrust', notation: 'barbell_total', sets: 2, load: 90, reps: 8, unit: 'lb' } as const;
  const session = configureAccessory(draft, plan, [], 2_000);
  const index = session.exercises.length - 1;
  writePendingSetEdit(key(session, index), { load: 95 }, session);
  assert.equal(hasPendingSetEdits(session), true);
  const adjusted = configureAccessory(session, { ...plan, load: 110 }, [], 3_000);
  assert.equal(hasPendingSetEdits(adjusted), false);
  reconcilePendingSetEdits(adjusted);
  writePendingSetEdit(key(adjusted, index, 1), { reps: 9 }, adjusted);
  const removed = removeExtraSet(adjusted, 'extra-hip-thrust', adjusted.exercises[index].sets[1].setId, 4_000);
  reconcilePendingSetEdits(removed);
  assert.equal(phone.length, 0);
});

test('newer drafts survive stale tab writes and cleanup, global reset only touches pending input', () => {
  const other = { ...draft, profileId: 'someone-else' };
  const newer = { ...draft, updatedTime: 2_000 };
  phone.setItem('jnt2_profiles', 'untouched');
  writePendingSetEdit(key(), { reps: 8 }, newer);
  writePendingSetEdit(key(other), { rir: 3 }, other);
  assert.equal(writePendingSetEdit(key(), { reps: 9 }, draft), false);
  clearPendingSetEdits(draft);
  reconcilePendingSetEdits({ ...draft, exercises: [] });
  assert.deepEqual(readPendingSetEdit(key()), { reps: 8 });
  clearPendingSetEdits(newer);
  assert.equal(hasPendingSetEdits(newer), false);
  assert.equal(hasPendingSetEdits(other), true);
  assert.equal(clearAllPendingSetEdits(), true);
  assert.equal(phone.length, 1);
  assert.equal(phone.getItem('jnt2_profiles'), 'untouched');
});

test('malformed, invalid and foreign storage values never become pending set input', () => {
  for (const edit of [{ load: -1 }, { rir: 4 }, { reps: 0.5 }, { load: null }, { reps: '8' }, { completed: true }, {}, []]) {
    phone.setItem(key(), JSON.stringify({ updatedTime: 1_000, edit }));
    assert.equal(readPendingSetEdit(key()), null);
  }
  phone.setItem(key(), '{');
  assert.equal(readPendingSetEdit(key()), null);
  assert.equal(writePendingSetEdit(key(), { load: NaN }), false);
  assert.equal(writePendingSetEdit('jnt2_profiles', { load: 20 }), false);
  assert.equal(phone.getItem('jnt2_profiles'), null);
});

test('quota failure keeps the most recent input in this tab and never claims it persisted', () => {
  writePendingSetEdit(key(), { load: 70 }, draft);
  phone.full = true;
  assert.equal(writePendingSetEdit(key(), { load: 75 }, draft), false);
  assert.equal(pendingEditAtRisk(key()), true);
  assert.deepEqual(readPendingSetEdit(key()), { load: 75 });
  assert.equal(JSON.parse(phone.getItem(key())!).edit.load, 70);
  phone.full = false;
  assert.equal(writePendingSetEdit(key(), { load: 80 }, draft), true);
  assert.equal(pendingEditAtRisk(key()), false);
  assert.deepEqual(readPendingSetEdit(key()), { load: 80 });
});

test('blocked storage still permits a remount and local removal of unlogged edits', () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked'); } });
  assert.equal(writePendingSetEdit(key(), { load: 100, reps: 4 }, draft), false);
  assert.equal(hasPendingSetEdits(draft), true);
  assert.equal(pendingEditAtRisk(key()), true);
  assert.equal(clearPendingLoads(draft, draft.exercises[0].slotId), false);
  assert.equal(readPendingSetEdit(key())?.reps, 4);
  assert.equal(readPendingSetEdit(key())?.load, undefined);
  assert.equal(clearAllPendingSetEdits(), false);
  assert.equal(hasPendingSetEdits(draft), false);
});

test('cleanup leaves an entry changed by another tab between inspection and removal intact', () => {
  const id = key();
  writePendingSetEdit(id, { load: 5 }, draft);
  const read = phone.getItem.bind(phone);
  let inspected = false;
  phone.getItem = name => {
    const value = read(name);
    if (name === id && !inspected) {
      inspected = true;
      phone.setItem(id, JSON.stringify({ updatedTime: draft.updatedTime, edit: { load: 10 } }));
    }
    return value;
  };
  assert.equal(clearPendingSetEdits(draft), false);
  assert.deepEqual(readPendingSetEdit(id), { load: 10 });
});

test('a storage adapter that silently ignores writes does not report a successful save', () => {
  phone.setItem = () => {};
  assert.equal(writePendingSetEdit(key(), { load: 65 }, draft), false);
  assert.equal(pendingEditAtRisk(key()), true);
  assert.equal(phone.length, 0);
  assert.deepEqual(readPendingSetEdit(key()), { load: 65 });
  assert.equal(clearPendingSetEdits(draft), true);
  assert.equal(pendingEditAtRisk(key()), false);
  assert.equal(hasPendingSetEdits(draft), false);
});

function missedTarget() {
  const top = draft.exercises[0];
  return logSet(draft, top.slotId, top.sets[0].setId, top.sets[0].prescribedReps - 1, 155, 1, 2_000);
}

test('a pending back-off choice accepts only a load and retires on a committed decision or undo', () => {
  const waiting = missedTarget();
  const top = waiting.exercises[0];
  const choice = pendingDecisionKey(waiting, top);
  assert.ok(choice);
  assert.equal(pendingDecisionKey(draft, draft.exercises[0]), '');
  assert.equal(pendingDecisionKey({ ...waiting, status: 'completed' }, top), '');
  assert.equal(writePendingSetEdit(choice, { reps: 3 }, waiting), false);
  assert.equal(writePendingSetEdit(choice, { load: 90, rir: 1 }), false);
  assert.equal(writePendingSetEdit(choice, { load: 90 }, draft), false);
  assert.equal(writePendingSetEdit(choice, { load: '' }, waiting), true);
  assert.equal(hasPendingSetEdits(waiting), true);
  assert.deepEqual(readPendingSetEdit(choice), { load: '' });
  assert.equal(writePendingSetEdit(choice, { load: 125 }, waiting), true);
  assert.equal(reconcilePendingSetEdits(waiting, draft), true);
  assert.deepEqual(readPendingSetEdit(choice), { load: 125 });
  assert.equal(readPendingSetEdit(key(waiting, 0, 1)), null);
  assert.equal(top.manualBackoffLoad, undefined);
  const undone = undoSet(waiting, top.slotId, top.sets[0].setId, 3_000);
  assert.equal(reconcilePendingSetEdits(undone, waiting), true);
  assert.equal(readPendingSetEdit(choice), null);

  writePendingSetEdit(choice, { load: 125 }, waiting);
  const chosen = chooseBackoffLoad(waiting, top.slotId, 125, 3_000);
  assert.equal(reconcilePendingSetEdits(chosen, waiting), true);
  assert.equal(readPendingSetEdit(choice), null);
  assert.equal(hasPendingSetEdits(chosen), false);
  assert.equal(writePendingSetEdit(choice, { load: 140 }, chosen), false);
});

test('a manual back-off choice supersedes weights but keeps pending effort and other slots', () => {
  const waiting = missedTarget();
  const top = waiting.exercises[0];
  writePendingSetEdit(key(waiting, 0, 1), { load: 120, reps: '', rir: 0 }, waiting);
  writePendingSetEdit(key(waiting, 0, 2), { load: 130 }, waiting);
  writePendingSetEdit(key(waiting, 1), { load: 45, reps: 12 }, waiting);
  const chosen = chooseBackoffLoad(waiting, top.slotId, 125, 3_000);
  assert.equal(reconcilePendingSetEdits(chosen, waiting), true);
  assert.deepEqual(readPendingSetEdit(key(chosen, 0, 1)), { reps: '', rir: 0 });
  assert.equal(readPendingSetEdit(key(waiting, 0, 1)), null);
  assert.equal(readPendingSetEdit(key(chosen, 0, 2)), null);
  assert.deepEqual(readPendingSetEdit(key(chosen, 1)), { load: 45, reps: 12 });

  // Another tab may have already edited this row after the choice.
  const revised = chooseBackoffLoad(chosen, top.slotId, 130, 4_000);
  writePendingSetEdit(key(revised, 0, 1), { reps: 8, rir: 3 }, revised);
  assert.equal(reconcilePendingSetEdits(revised, chosen), true);
  assert.deepEqual(readPendingSetEdit(key(revised, 0, 1)), { reps: 8, rir: 3 });
});

test('migrating a back-off decision never carries effort to a changed exercise', () => {
  const waiting = missedTarget();
  writePendingSetEdit(key(waiting, 0, 1), { reps: 7 }, waiting);
  const swapped = chooseBackoffLoad(waiting, waiting.exercises[0].slotId, 105, 3_000);
  swapped.exercises[0].exerciseId = 'belted-squat';
  assert.equal(reconcilePendingSetEdits(swapped, waiting), true);
  assert.equal(hasPendingSetEdits(swapped), false);
  assert.equal(phone.length, 0);
});

test('blocked storage keeps reps and RIR in memory across choice and undo', () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked'); } });
  const waiting = missedTarget();
  const top = waiting.exercises[0];
  const choice = pendingDecisionKey(waiting, top);
  assert.equal(writePendingSetEdit(choice, { load: 125 }, waiting), false);
  assert.equal(writePendingSetEdit(key(waiting, 0, 1), { load: 120, reps: 3, rir: 1 }, waiting), false);
  const chosen = chooseBackoffLoad(waiting, top.slotId, 125, 3_000);
  assert.equal(reconcilePendingSetEdits(chosen, waiting), false);
  assert.equal(readPendingSetEdit(choice), null);
  assert.equal(pendingEditAtRisk(key(chosen, 0, 1)), true);
  assert.deepEqual(readPendingSetEdit(key(chosen, 0, 1)), { reps: 3, rir: 1 });
  const undone = undoSet(chosen, top.slotId, top.sets[0].setId, 4_000);
  assert.equal(reconcilePendingSetEdits(undone, chosen), false);
  assert.deepEqual(readPendingSetEdit(key(undone, 0, 1)), { reps: 3, rir: 1 });
});
