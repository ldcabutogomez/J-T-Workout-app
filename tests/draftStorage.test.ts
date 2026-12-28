import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkoutSession, finalizeSession, logSet, makeSkippedSession } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import { DraftConflictError, StorageService } from '../src/storage/db';
import type { WorkoutSession } from '../src/types';
import { profile } from './helpers';

const lifter = profile();
const partner = profile({ id: 'p2', unit: 'kg', equipmentIncrement: 2.5 });
const newDraft = (p = lifter, day = 1, now = 100) => createWorkoutSession(p, getDayPrescription(1, day, p), now);
const logged = (draft: WorkoutSession, load = 135) => {
  const slot = draft.exercises[0];
  return logSet(draft, slot.slotId, slot.sets[0].setId, 10, load, 2, draft.updatedTime);
};
const persisted = (row: WorkoutSession) => JSON.parse(JSON.stringify(row));

async function fixture() {
  const rows = new Map<string, string>();
  let fail: string | undefined;
  const storage = {
    getItem: (key: string) => rows.get(key) ?? null,
    removeItem: (key: string) => rows.delete(key),
    setItem(key: string, value: string) {
      if (key === fail) {
        fail = undefined;
        throw new DOMException('Synthetic quota fault', 'QuotaExceededError');
      }
      rows.set(key, value);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  const open = () => new StorageService('test-drafts', 'draft');
  const a = open();
  await a.saveProfile(lifter);
  await a.saveProfile(partner);
  return { a, b: open(), open, rows, failOnce: (store: string) => { fail = 'draft_' + store; } };
}

test('a live draft prevents skip, unrelated completion, replacement, and new cycle for that lifter only', async () => {
  const { a, b, open, rows } = await fixture();
  const current = logged(newDraft());
  await a.saveActiveSession(current);
  const other = makeSkippedSession(lifter, getDayPrescription(1, 2, lifter), 120);
  const before = new Map(rows);
  await assert.rejects(b.completeAndAdvance(other, lifter), DraftConflictError);
  await assert.rejects(b.completeAndAdvance(other, lifter, undefined, current), DraftConflictError);
  await assert.rejects(b.completeAndAdvance(finalizeSession(newDraft(lifter, 2)), lifter, undefined, current), DraftConflictError);
  await assert.rejects(b.saveActiveSession(newDraft(lifter, 2), current), DraftConflictError);
  await assert.rejects(b.startNewCycle({ ...lifter, cycleId: 'c2' }, 'c1'), DraftConflictError);
  assert.deepEqual(rows, before);
  const partnerSkip = makeSkippedSession(partner, getDayPrescription(1, 2, partner), 120);
  assert.equal((await b.completeAndAdvance(partnerSkip, partner)).advanced, true);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(current));
});

test('same-millisecond saves compare all fields. Stale tabs cannot overwrite, discard, finish or resurrect a draft', async () => {
  const { a, b, open } = await fixture();
  const initial = newDraft();
  await a.saveActiveSession(initial);
  const stale = (await b.getActiveSession(lifter.id))!;
  const newer = logged(initial);
  assert.equal(stale.updatedTime, newer.updatedTime);
  await a.saveActiveSession(newer, initial);
  await assert.rejects(b.saveActiveSession(logged(stale, 155), stale), DraftConflictError);
  await assert.rejects(b.saveActiveSession(logged(stale, 155)), DraftConflictError);
  await assert.rejects(b.clearActiveSession(lifter.id, stale), DraftConflictError);
  await assert.rejects(b.completeAndAdvance(finalizeSession(stale), lifter, undefined, stale), DraftConflictError);
  await assert.rejects(b.saveAccessories(lifter, [], stale, stale), DraftConflictError);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(newer));
  const finished = await a.completeAndAdvance(finalizeSession(newer), lifter, undefined, newer);
  assert.equal(finished.advanced, true);
  await assert.rejects(b.saveActiveSession(newer, newer), DraftConflictError);
  await assert.rejects(b.saveActiveSession(initial, null), DraftConflictError);
  await assert.rejects(b.saveActiveSession(newDraft(lifter, 1, 150), null, lifter), DraftConflictError);
  await assert.rejects(b.completeAndAdvance(makeSkippedSession(lifter, getDayPrescription(1, 1, lifter), 150), lifter), DraftConflictError);
  assert.equal(await open().getActiveSession(lifter.id), null);
  assert.deepEqual(await open().getSessionHistory(lifter.id), [persisted(finished.session)]);
});

test('a stale same-millisecond Skip cannot report success by replaying a finished workout ID', async () => {
  const { a, b, open } = await fixture();
  const current = logged(newDraft());
  const skip = makeSkippedSession(lifter, getDayPrescription(1, 1, lifter), current.startTime);
  assert.equal(current.sessionId, skip.sessionId);
  await a.saveActiveSession(current);
  const saved = await a.completeAndAdvance(finalizeSession(current), lifter, undefined, current);
  await assert.rejects(b.completeAndAdvance(skip, lifter), DraftConflictError);
  assert.deepEqual(await open().getSessionHistory(lifter.id), [persisted(saved.session)]);
});

test('discard and the next start invalidate queued writes from another tab', async () => {
  const { a, b, open } = await fixture();
  const draft = newDraft();
  await a.saveActiveSession(draft);
  await a.clearActiveSession(lifter.id, draft);
  await assert.rejects(b.saveActiveSession(logged(draft), draft), DraftConflictError);
  assert.equal(await open().getActiveSession(lifter.id), null);
  const next = newDraft(lifter, 3);
  await a.saveActiveSession(next);
  await assert.rejects(b.clearActiveSession(lifter.id, draft), DraftConflictError);
  await assert.rejects(b.completeAndAdvance(finalizeSession(draft), lifter, undefined, draft), DraftConflictError);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(next));
});

test('quota rejection does not acknowledge a set or let a dependent queued change bypass the failed predecessor', async () => {
  const { a, open, failOnce } = await fixture();
  const start = newDraft();
  const after = logged(start);
  await a.saveActiveSession(start);
  failOnce('activeSessions');
  const first = a.saveActiveSession(after, start);
  const second = a.saveActiveSession({ ...after, note: 'queued' }, after);
  await assert.rejects(first, { name: 'QuotaExceededError' });
  await assert.rejects(second, DraftConflictError);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(start));
  await a.saveActiveSession(after, start);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(after));
});

test('failure on any completion key rolls back history, progression and both lifters’ drafts', async () => {
  const { a, open, rows, failOnce } = await fixture();
  const workout = logged(newDraft());
  const untouched = newDraft(partner);
  await a.saveActiveSession(workout);
  await a.saveActiveSession(untouched);
  const final = finalizeSession(workout);
  const before = new Map(rows);
  for (const store of ['sessions', 'profiles', 'activeSessions']) {
    failOnce(store);
    await assert.rejects(a.completeAndAdvance(final, lifter, undefined, workout), { name: 'QuotaExceededError' });
    assert.deepEqual(rows, before);
  }
  const saved = await a.completeAndAdvance(final, lifter, undefined, workout);
  assert.equal(saved.profile.currentDay, 2);
  assert.equal((await a.completeAndAdvance(final, lifter)).advanced, false);
  assert.deepEqual(await open().getSessionHistory(lifter.id), [persisted(saved.session)]);
  assert.equal(await open().getActiveSession(lifter.id), null);
  assert.deepEqual(await open().getActiveSession(partner.id), persisted(untouched));
});

test('coupled profile and draft changes commit together and require both original snapshots', async () => {
  const { a, b, open, rows, failOnce } = await fixture();
  const draft = newDraft();
  const proposed = { ...lifter, exerciseOrder: { W1D1: ['a', 'b'] } };
  const reordered = { ...draft, exercises: [...draft.exercises].reverse() };
  await a.saveActiveSession(draft);
  const before = new Map(rows);
  failOnce('activeSessions');
  await assert.rejects(a.saveWorkoutUpdate(lifter, proposed, draft, reordered), { name: 'QuotaExceededError' });
  assert.deepEqual(rows, before);
  const profileAfter = await a.saveWorkoutUpdate(lifter, proposed, draft, reordered);
  await assert.rejects(b.saveWorkoutUpdate(lifter, proposed, reordered, draft), DraftConflictError);
  await assert.rejects(b.saveWorkoutUpdate(profileAfter, lifter, draft, reordered), DraftConflictError);
  assert.deepEqual((await open().getProfiles())[0], profileAfter);
  assert.deepEqual(await open().getActiveSession(lifter.id), persisted(reordered));
});

test('history edits preserve original time and progression, reject stale copies and cannot be deleted mid-edit', async () => {
  const { a, b, open } = await fixture();
  const final = finalizeSession(logged(newDraft()), 222);
  const first = await a.completeAndAdvance(final, lifter);
  const edit = { ...first.session, status: 'active' as const, isEditingCompleted: true, updatedTime: 333 };
  await a.saveActiveSession(edit, null);
  await assert.rejects(b.deleteSession(final.sessionId), DraftConflictError);
  const changed = { ...edit, note: 'correction' };
  await a.saveActiveSession(changed, edit);
  const saved = await a.completeAndAdvance({ ...finalizeSession(changed, 444), isEditingCompleted: false }, first.profile, undefined, changed);
  assert.equal(saved.advanced, false);
  assert.equal(saved.profile.currentDay, 2);
  assert.equal(saved.session.completedTime, 222);
  await assert.rejects(b.saveActiveSession(edit, null), DraftConflictError);
  const duplicate = await b.completeAndAdvance(final, lifter);
  assert.equal(duplicate.session.note, 'correction');
  assert.deepEqual(await open().getSessionHistory(lifter.id), [persisted(saved.session)]);
});

test('a browser lacking both transactional storage and Web Locks still permits reading and export', async () => {
  const { a, open } = await fixture();
  const draft = newDraft();
  await a.saveActiveSession(draft);
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    await assert.rejects(a.saveActiveSession(logged(draft), draft), /Web Locks/);
    assert.deepEqual(JSON.parse(await open().exportBackup()).activeSessions, [persisted(draft)]);
  } finally {
    if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore); else Reflect.deleteProperty(globalThis, 'window');
    if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore); else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
