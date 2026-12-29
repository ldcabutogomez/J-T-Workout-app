import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';
import {
  addExtraExercise, createWorkoutSession, finalizeSession, logSet, makeSkippedSession, undoSet,
} from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import { swapKey } from '../src/program/swapOptions';
import { StorageService } from '../src/storage/db';
import { isWorkoutPaused, toggleWorkoutTimer, workoutElapsedMs } from '../src/lib/workoutTimer';
import { BACKUP_APP, SCHEMA_VERSION } from '../src/storage/schema';
import type { BackupExportData, WorkoutSession } from '../src/types';
import { completeSession, profile } from './helpers';

const records = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => records.get(key) ?? null,
  setItem: (key: string, value: string) => records.set(key, value),
  removeItem: (key: string) => records.delete(key),
} });

const owner = profile({ id: 'test-a' });
const partner = profile({ id: 'test-b', unit: 'kg', equipmentIncrement: 1.25 });
const open = (key: string) => new StorageService(key, key);
const jsonCopy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const edit = (row: WorkoutSession): WorkoutSession => ({
  ...structuredClone(row), status: 'active', isEditingCompleted: true, updatedTime: row.updatedTime + 1,
});
const backup = (sessions: WorkoutSession[], activeSessions: WorkoutSession[] = []): BackupExportData => ({
  app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: 10000, profiles: [owner, partner], sessions, activeSessions, runs: [],
});

test('a backup during a history correction restores both versions and can finish the edit without advancing twice', async () => {
  const db = open('edit-before');
  await db.saveProfile(owner);
  await db.saveProfile(partner);
  const { session: original, profile: advanced } = await db.completeAndAdvance(completeSession(owner), owner);
  const editing = edit(original);
  await db.saveActiveSession(editing);
  const { slotId, sets } = editing.exercises[0];
  const corrected = logSet(undoSet(editing, slotId, sets[0].setId), slotId, sets[0].setId, 8, 142.5, 2);
  const working = addExtraExercise(corrected, 'Hip Thrust');
  working.exercises.reverse();
  working.note = 'Correction still in progress';
  await db.saveActiveSession(working, editing);
  const draftB = createWorkoutSession(partner, getDayPrescription(1, 3, partner), 800);
  await db.saveActiveSession(draftB);

  const exported = await db.exportBackup();
  const target = open('edit-after');
  const result = await target.importBackup(exported);
  assert.equal(result.success, true, result.message);
  const restored = (await open('edit-after').getActiveSession(owner.id))!;
  assert.deepEqual(restored, jsonCopy(working));
  assert.deepEqual(await target.getSessionHistory(owner.id), jsonCopy([original]));
  assert.deepEqual(await target.getActiveSession(partner.id), jsonCopy(draftB));
  const before = await target.getProfiles();
  const finished = finalizeSession(restored);
  const saved = await target.completeAndAdvance(finished, advanced, undefined, restored);
  assert.equal(saved.advanced, false);
  assert.deepEqual(await target.getProfiles(), before);
  const history = await target.getSessionHistory(owner.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].isEditingCompleted, false);
  assert.deepEqual(JSON.parse(await target.exportBackup()).sessions, history);
  assert.equal(history[0].completedTime, original.completedTime);
  assert.equal(history[0].sessionId, original.sessionId);
  assert.equal(history[0].exercises.find(e => e.slotId === slotId)!.sets[0].load, 142.5);
  assert.equal(await target.getActiveSession(owner.id), null);
  assert.deepEqual(await db.getSessionHistory(owner.id), jsonCopy([original]));
});

test('a different ordering of JSON object keys does not invalidate an otherwise identical edit', async () => {
  const row = completeSession(owner);
  const draft = edit(row);
  draft.settingsSnapshot = Object.fromEntries(Object.entries(row.settingsSnapshot).reverse()) as typeof row.settingsSnapshot;
  const result = await open('ordered').importBackup(JSON.stringify(backup([row], [draft])));
  assert.equal(result.success, true, result.message);
});

test('each supported format restores all 48 workout snapshots with legacy units and reordered exercises intact', async () => {
  const sessions = Array.from({ length: 48 }, (_, i) => {
    const p = i % 2 ? owner : partner;
    const row = completeSession(p, Math.floor(i / 4) + 1, i % 4 + 1, 2000 + i);
    delete row.timer;
    row.exercises.reverse().forEach(exercise => { delete exercise.loadNotation; });
    return row;
  });
  const original = jsonCopy(sessions);
  for (let version = 2; version <= SCHEMA_VERSION; version++) {
    const data = { ...backup(sessions), version, runs: version < 4 ? undefined : [] };
    const target = open('version-' + version);
    const result = await target.importBackup(JSON.stringify(data));
    assert.equal(result.success, true, 'format ' + version + ' ' + result.message);
    assert.deepEqual(JSON.parse(await target.exportBackup()).sessions, original);
  }
});

test('partial, skipped and custom history edits round-trip with earlier cycle and saved snapshots intact', async () => {
  const day = getDayPrescription(6, 1, owner);
  const partial = finalizeSession(createWorkoutSession(owner, day, 10), 11);
  const skip = makeSkippedSession(owner, day, 20);
  const custom = createCustomWorkoutSession(owner, {
    id: 'template', name: 'Synthetic', createdAt: 1, updatedAt: 2,
    exercises: [{ id: 'ex', exerciseId: 'curl', name: 'Curl', sets: [{ id: 'a', mode: 'failure', reps: 0 }] }],
  }, 30);
  const first = custom.exercises[0];
  const done = finalizeSession(logSet(custom, first.slotId, first.sets[0].setId, 12, 17.5, 0, 31), 32);
  for (const row of [partial, skip, done]) {
    const data = backup([row], [edit(row)]);
    data.profiles[0] = { ...owner, cycleId: 'c2', unit: 'kg' };
    const target = open(row.sessionId);
    const result = await target.importBackup(JSON.stringify(data));
    assert.equal(result.success, true, result.message);
    assert.deepEqual(await target.getActiveSession(owner.id), jsonCopy(edit(row)));
    assert.deepEqual(await target.getSessionHistory(owner.id), jsonCopy([row]));
  }
  done.exercises[0].sets[0].completed = false;
  done.exercises[0].sets[0].actualReps = null;
  assert.equal((await open('bad-custom').importBackup(JSON.stringify(backup([done])))).success, false);
  done.exercises = [];
  assert.equal((await open('empty-custom').importBackup(JSON.stringify(backup([done])))).success, false);
});

test('two profiles can resume their own edited lower-body replacements with the original units and prescriptions', async () => {
  const data = backup([]);
  for (const [index, movement] of ['hip-thrust', 'romanian-deadlift'].entries()) {
    const p = data.profiles[index];
    const day = index === 0 ? 1 : 3;
    const first = getDayPrescription(12, day, p).exercises[0];
    const key = swapKey(first.slotId, first.exerciseId);
    const saved = completeSession({ ...p, exerciseSwaps: { [key]: 'lower:' + movement } }, 12, day);
    const row = saved.exercises[0];
    assert.equal(row.exerciseId, movement);
    assert.ok(row.sets.every(set => set.type === 'straight' && set.unit === p.unit));
    data.sessions.push(saved);
    data.activeSessions.push(undoSet(edit(saved), row.slotId, row.sets[0].setId));
  }
  const target = open('both-edits');
  const result = await target.importBackup(JSON.stringify(data));
  assert.equal(result.success, true, result.message);
  const restored = JSON.parse(await target.exportBackup());
  assert.deepEqual(restored.sessions, jsonCopy(data.sessions));
  assert.deepEqual(restored.activeSessions, jsonCopy(data.activeSessions));
});

async function rejectWithoutWriting(name: string, data: BackupExportData, mutations: Array<(copy: BackupExportData) => void>) {
  const target = open(name);
  await target.saveProfile(partner);
  await target.saveActiveSession(createWorkoutSession(partner, getDayPrescription(2, 1, partner), 800));
  const before = new Map(records);
  for (const change of mutations) {
    const damaged = structuredClone(data);
    change(damaged);
    const result = await target.importBackup(JSON.stringify(damaged), 'replace-all');
    assert.equal(result.success, false, String(change));
    assert.deepEqual(records, before, String(change));
  }
}

test('only an editor belonging to the exact original may share its ID', async () => {
  const original = completeSession(owner);
  await rejectWithoutWriting('broken-edit', backup([original], [edit(original)]), [
    b => { b.sessions = []; },
    b => { b.sessions.push(original); },
    b => { b.activeSessions.push(edit(original)); },
    b => { delete b.activeSessions[0].isEditingCompleted; },
    b => { b.activeSessions[0].sessionId = 'different'; },
    b => { b.activeSessions[0].profileId = partner.id; },
    b => { b.activeSessions[0].cycleId = 'c2'; },
    b => { b.activeSessions[0].startTime++; },
    b => { b.activeSessions[0].completedTime = 123; },
    b => { b.activeSessions[0].isSkipped = true; },
    b => { b.activeSessions[0].settingsSnapshot.trainingMaxes.squat = 1234; },
    b => { b.activeSessions[0].prescriptionSnapshot.title = 'Changed prescription'; },
    b => { b.activeSessions[0] = { ...edit(completeSession(owner, 2, 3)), sessionId: original.sessionId }; },
  ]);
});

test('a completion claim requires the prescribed slots and sets and matching status, owner, flags and units', async () => {
  await rejectWithoutWriting('damaged-records', backup([completeSession(owner)]), [
    b => { b.sessions[0].exercises = []; },
    b => { b.profiles = []; b.sessions = []; },
    b => { b.timestamp = -1; },
    b => { Object.assign(b.profiles[0], { tone: ['minimal'] }); },
    b => { Object.assign(b.profiles[0], { tone: { toString: 'minimal' } }); },
    b => { b.version = 2; Object.assign(b.profiles[0], { lowerAccessories: [null] }); },
    b => { b.sessions[0] = addExtraExercise(b.sessions[0], 'Hip Thrust'); },
    b => { b.sessions[0].exercises.pop(); },
    b => { b.sessions[0].exercises[0].sets.pop(); },
    b => { b.sessions[0].exercises[0].sets[0].completed = false; b.sessions[0].exercises[0].sets[0].actualReps = null; },
    b => { b.sessions[0].exercises[0].exerciseId = 'unrelated'; },
    b => { b.sessions[0].exercises[0].sets[0].prescribedReps++; },
    b => { b.sessions[0].exercises[0].sets[0].unit = 'kg'; },
    b => { b.sessions[0].exercises[0].sets[0].load = null; },
    b => { b.sessions[0].exercises[0].manualLoadDecisionPending = true; },
    b => { b.sessions[0].prescriptionSnapshot.exercises[0].prescribedSets[0].setNumber = 3; },
    b => { b.sessions[0].prescriptionSnapshot.exercises = []; },
    b => { b.sessions[0].profileId = 'orphan'; },
    b => { b.sessions[0].workoutKind = 'custom'; },
    b => { delete b.sessions[0].completedTime; },
    b => { b.sessions[0].isPartial = true; },
    b => { b.sessions[0].isSkipped = true; },
    b => { b.sessions[0].status = 'partial'; b.sessions[0].isPartial = true; },
    b => { b.sessions[0].status = 'skipped'; b.sessions[0].isSkipped = true; },
    b => { b.sessions[0].isDemo = true; },
  ]);
});

test('a paused draft keeps active time, cursor and remaining rest through export and restore', async () => {
  const draft = createWorkoutSession(owner, getDayPrescription(1, 1, owner), 1000);
  const slotId = draft.exercises[1].slotId;
  const paused = toggleWorkoutTimer(draft, 7000, { restMs: 42650, slotId });
  const from = open('pause-source');
  await from.saveProfile(owner);
  await from.saveActiveSession(paused);
  const target = open('pause-destination');
  const saved = await from.exportBackup();
  assert.equal((await target.importBackup(saved)).success, true);
  const restored = (await target.getActiveSession(owner.id))!;
  assert.ok(isWorkoutPaused(restored));
  assert.deepEqual(restored.timer, { accumulatedMs: 6000, runningSince: null, pausedSlotId: slotId, pausedRestMs: 42650 });
  assert.equal(workoutElapsedMs(restored, 900_000), 6000);
  const resumed = toggleWorkoutTimer(restored, 900_000);
  assert.equal(workoutElapsedMs(resumed, 900_750), 6750);
  assert.equal(isWorkoutPaused({ ...restored, isEditingCompleted: true }), false);
  for (const change of [{ pausedRestMs: -1 }, { pausedSlotId: [] }, { runningSince: 42 }]) {
    const corrupt = JSON.parse(saved);
    Object.assign(corrupt.activeSessions[0].timer, change);
    assert.equal((await target.importBackup(JSON.stringify(corrupt))).success, false);
    assert.deepEqual((await target.getActiveSession(owner.id))?.timer, restored.timer);
  }
});
