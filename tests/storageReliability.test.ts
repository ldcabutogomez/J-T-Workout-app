import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkoutSession, makeSkippedSession } from '../src/engine/sessionEngine';
import { pendingSetKey, readPendingSetEdit, writePendingSetEdit } from '../src/lib/pendingSetEdits';
import { pendingNoteText, stageNote } from '../src/lib/pendingNotes';
import { backupDue, recordBackup } from '../src/lib/backupStatus';
import { getDayPrescription } from '../src/program/prescriptions';
import { StorageService, DraftConflictError } from '../src/storage/db';
import { deliveryKey, queuePosts, readDeliveries, writeDeliveries } from '../src/sync/activityDelivery';
import type { RunSession } from '../src/types';
import { completeSession, profile } from './helpers';

const p = profile({ schedule: { anchor: '2026-10-05', days: [0, 1, 3, 4], moves: {} } });
const prescription = getDayPrescription(1, 1, p);
const open = () => new StorageService('synthetic-local', 'test-reliability');
async function fixture() {
  const data = new Map<string, string>();
  let refuse: string | null = null;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index],
    getItem: (key: string) => data.get(key) ?? null,
    setItem(key: string, value: string) {
      if (key === refuse) throw new Error('Synthetic quota fault');
      data.set(key, value);
    },
    removeItem: (key: string) => data.delete(key),
  } });
  const db = open();
  await db.saveProfile(p, null);
  return { db, data, fault: (key: string | null) => { refuse = key; } };
}

test('pending privacy and display edits merge, while stale schedules and completed slots cannot replay', async () => {
  const { db } = await fixture();
  const [a, b] = await Promise.all([
    db.saveProfile({ ...p, shareLive: false }, p),
    db.saveProfile({ ...p, largeGymMode: true }, p),
  ]);
  assert.equal(a.shareLive, false);
  assert.equal(b.shareLive, false);
  assert.equal(b.largeGymMode, true);
  const stale = open();
  const day1 = makeSkippedSession(p, prescription, 300);
  const initial = db.getHistoryRevision();
  await db.completeAndAdvance(day1, b);
  assert.notEqual(db.getHistoryRevision(), initial);
  const changed = await stale.saveProfile({ ...p, weeklyGoalSessions: 5 }, p);
  assert.equal(changed.currentDay, 2);
  assert.equal(changed.shareLive, false);
  assert.equal(changed.weeklyGoalSessions, 5);
  await assert.rejects(stale.saveProfile({ ...p, schedule: { ...p.schedule!, days: [0, 1, 4, 5] } }, p), DraftConflictError);
  const draft = createWorkoutSession(changed, prescription, 400);
  await assert.rejects(stale.saveActiveSession(draft, null, changed), DraftConflictError);
  await assert.rejects(stale.saveWorkoutUpdate(changed, changed, null, draft), DraftConflictError);
  await assert.rejects(stale.completeAndAdvance(makeSkippedSession(changed, prescription, 500), changed), DraftConflictError);
  await assert.rejects(stale.saveProfile(p, null), DraftConflictError);
  assert.equal((await db.getSessionHistory(p.id)).length, 1);
  assert.equal(await db.getActiveSession(p.id), null);
});

test('competing edits to the same schedule are rejected even when the program position did not change', async () => {
  const { db } = await fixture();
  const next = await db.saveProfile({ ...p, schedule: { ...p.schedule!, days: [0, 2, 4, 5] } }, p);
  await assert.rejects(open().saveProfile({ ...p, schedule: { ...p.schedule!, days: [0, 1, 4, 5] } }, p), DraftConflictError);
  assert.deepEqual((await db.getProfile(p.id))?.schedule, next.schedule);
  await assert.rejects(db.saveActiveSession(createWorkoutSession(p, prescription, 500), null, p), DraftConflictError);
  await assert.rejects(db.completeAndAdvance(makeSkippedSession(p, prescription, 500), p), DraftConflictError);
});

test('Undo restores matching local inputs, stops outgoing posts and never exports those entries', async () => {
  const { db, data, fault } = await fixture();
  const draft = createWorkoutSession(p, prescription, 1000);
  await db.saveActiveSession(draft);
  const exercise = draft.exercises[0];
  const key = pendingSetKey(draft, exercise, exercise.sets[0]);
  const another = pendingSetKey({ ...draft, profileId: 'other' }, exercise, exercise.sets[0]);
  assert.ok(writePendingSetEdit(key, { load: 155, reps: '' }, draft));
  assert.ok(writePendingSetEdit(another, { load: 777 }));
  assert.ok(stageNote(draft, exercise, 'local only'));
  const scope = deliveryKey('synthetic', p.id, 'user-a');
  const post = queuePosts({}, [{
    sourceId: 'r:test', kind: 'run', createdAt: 1000,
    summary: { kind: 'run', title: 'Run', duration: '27 min', distance: '3 mi', pace: '9 min/mi', wrap: 'local caption' },
  }])!;
  assert.ok(writeDeliveries(scope, post));
  const backup = await db.exportBackup();
  assert.doesNotMatch(backup, /local only|local caption|jnt2_pending/);
  const collision = await db.importBackup(backup);
  assert.match(collision.message, /Unlogged inputs/);
  assert.match(collision.message, /Queued Activity/);
  assert.ok(writePendingSetEdit(key, { load: 154 }, draft));
  assert.equal((await collision.replace!()).success, false);
  const confirmed = await db.importBackup(backup);
  assert.equal((await confirmed.replace!()).success, true);
  assert.equal(readPendingSetEdit(key), null);
  assert.deepEqual(readDeliveries(scope), {});
  assert.doesNotMatch(await db.exportBackup(), /local only|local caption|jnt2_pending/);
  assert.ok(writePendingSetEdit(key, { load: 140 }, draft));
  assert.equal((await db.undoImport()).success, false, 'new input blocks destructive undo');
  assert.ok(writePendingSetEdit(key, null, draft));
  const before = new Map(data);
  fault(key);
  await assert.rejects(db.undoImport(), /Synthetic quota/);
  assert.deepEqual(data, before);
  fault(null);
  assert.equal((await open().undoImport()).success, true);
  assert.deepEqual(readPendingSetEdit(key), { load: 154 });
  assert.equal(readPendingSetEdit(another), null);
  assert.equal(pendingNoteText(draft, exercise), 'local only');
  assert.deepEqual(readDeliveries(scope), { 'r:test': { state: 'unconfirmed' } });
  assert.deepEqual(readDeliveries(deliveryKey('synthetic', p.id, 'user-b')), {});
});

test('verified repair keeps newer drafts, rejects unrelated owners and deduplicates warnings', async () => {
  const { db, data } = await fixture();
  const backup = await db.exportBackup();
  const draft = createWorkoutSession(p, prescription, 100);
  await db.saveActiveSession(draft);
  data.set('test-reliability_profiles', JSON.stringify([{ ...p, equipmentIncrement: 0 }]));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await open().getProfiles(), []);
    assert.equal(db.quarantinedCount(), 1);
  }
  assert.equal(await db.hasLocalRecords(), true);
  const before = new Map(data);
  const different = JSON.parse(backup);
  different.profiles[0].id = 'other';
  await assert.rejects(db.repairProfiles(JSON.stringify(different)), /original profile/);
  assert.deepEqual(data, before);
  await db.repairProfiles(backup);
  assert.equal((await db.getProfile(p.id))?.equipmentIncrement, 5);
  assert.deepEqual(await db.getActiveSession(p.id), JSON.parse(JSON.stringify(draft)));
  await assert.rejects(db.repairProfiles(backup), /usable profile/);
});

test('backup reminders include partial work, runs, history edits and later profile changes', async () => {
  await fixture();
  const now = 1_800_000_000_000;
  const old = now - 20 * 86_400_000;
  const row = completeSession(p, 1, 1, old - 100);
  const partial = { ...row, status: 'partial' as const, isPartial: true, updatedTime: now };
  const run: RunSession = { runId: 'run', profileId: p.id, startTime: old, createdTime: old, updatedTime: now,
    source: 'manual', durationSeconds: 300, distanceMeters: 750, distanceUnit: 'km', runType: 'easy' };
  assert.equal(backupDue([partial], old, now, 0), true);
  assert.equal(backupDue([{ ...row, updatedTime: now }], old, now, 0), true);
  assert.equal(backupDue([], old, now, 0, [run]), true);
  assert.equal(backupDue([partial, row, row], null, now, 0, [run]), true);
  recordBackup(old, 'same');
  assert.equal(backupDue([row], old, now, 0, [], 'same'), false);
  assert.equal(backupDue([row], old, now, 0, [], 'new'), true);
  assert.equal(backupDue([row], old, now, now + 1, [], 'new'), false);
});
