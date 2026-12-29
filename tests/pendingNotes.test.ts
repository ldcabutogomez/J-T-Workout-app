import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createWorkoutSession } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import {
  applyPendingNotes, clearAllPendingNotes, hasAnyPendingNotes, hasPendingNotes, hasVolatileNotes,
  pendingNoteText, pendingNotesKeys, reconcilePendingNotes, stageNote,
} from '../src/lib/pendingNotes';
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
  clearAllPendingNotes();
});

const lifter = profile();
const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), 1_000);

test('staged workout and exercise notes stay local to their owner, draft and movement', () => {
  const [exercise] = draft.exercises;
  const before = structuredClone(draft);
  assert.equal(stageNote(draft, undefined, 'Pin 7'), true);
  assert.equal(stageNote(draft, exercise, 'Low bar'), true);
  assert.deepEqual(draft, before);
  assert.equal(hasPendingNotes(draft), true);
  assert.equal(pendingNoteText(structuredClone(draft)), 'Pin 7');
  assert.equal(pendingNoteText(draft, { ...exercise, exerciseId: 'different' }), undefined);
  for (const change of [{ profileId: 'other' }, { startTime: 0 }, { sessionId: 'another' }, { isEditingCompleted: true }]) {
    assert.equal(hasPendingNotes({ ...draft, ...change }), false);
  }
  assert.equal(hasPendingNotes({ ...draft, updatedTime: draft.updatedTime - 1 }), false);
  const saved = applyPendingNotes(draft);
  assert.equal(saved.note, 'Pin 7');
  assert.equal(saved.exercises[0].userNote, 'Low bar');
  assert.equal(hasPendingNotes(draft), true, 'an attempted save is not a confirmed transaction');
  reconcilePendingNotes(saved);
  assert.equal(hasAnyPendingNotes(), false);
  assert.deepEqual(pendingNotesKeys(saved), pendingNotesKeys(draft), 'restore keys are independent of phone contents');
});

test('rapid blurs retain the latest note through earlier commits and explicit clearing', () => {
  stageNote(draft, undefined, 'First');
  const first = applyPendingNotes(draft);
  stageNote(draft, undefined, 'Second');
  const second = applyPendingNotes(first);
  stageNote(draft, undefined, 'Third');
  reconcilePendingNotes(first);
  assert.equal(pendingNoteText(first), 'Third');
  reconcilePendingNotes(second);
  assert.equal(pendingNoteText(second), 'Third');
  const third = applyPendingNotes(second);
  assert.equal(third.note, 'Third');
  reconcilePendingNotes(third);
  assert.equal(hasAnyPendingNotes(), false);
  stageNote(third, undefined, '');
  const cleared = applyPendingNotes(third);
  assert.equal(cleared.note, undefined);
  reconcilePendingNotes(cleared);
  assert.equal(hasAnyPendingNotes(), false);
});

test('quota failures retain in-memory edits until successful save, discard or reset', () => {
  phone.full = true;
  assert.equal(stageNote(draft, undefined, 'Still here'), false);
  assert.equal(hasVolatileNotes(), true);
  assert.equal(pendingNoteText(draft), 'Still here');
  const saved = applyPendingNotes(draft);
  assert.equal(saved.note, 'Still here');
  reconcilePendingNotes(saved);
  assert.equal(hasVolatileNotes(), false);
  phone.full = false;
  stageNote(draft, undefined, 'Discard me');
  stageNote({ ...draft, profileId: 'other' }, undefined, 'Keep me');
  reconcilePendingNotes(draft, true);
  assert.equal(hasPendingNotes(draft), false);
  assert.equal(hasAnyPendingNotes(), true);
  clearAllPendingNotes();
  assert.equal(hasAnyPendingNotes(), false);
});

test('a stale tab keeps its text in memory without replacing a newer note', () => {
  const newer = { ...draft, updatedTime: draft.updatedTime + 1 };
  stageNote(newer, undefined, 'Newer phone edit');
  assert.equal(stageNote(draft, undefined, 'Old tab'), false);
  assert.equal(hasVolatileNotes(), true);
  assert.equal(pendingNoteText(draft), 'Old tab');
  reconcilePendingNotes(draft, true);
  assert.equal(pendingNoteText(newer), 'Newer phone edit');
});
