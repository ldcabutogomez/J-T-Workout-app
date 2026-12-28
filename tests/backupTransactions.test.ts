import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkoutSession, logSet } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import { StorageService } from '../src/storage/db';
import { BACKUP_APP, SCHEMA_VERSION } from '../src/storage/schema';
import type { BackupExportData } from '../src/types';
import { completeSession, profile } from './helpers';

const prefix = 'synthetic-import';
const key = (name: string) => prefix + '_' + name;
const undo = 'pre_import_snapshot';
const collections = ['profiles', 'sessions', 'activeSessions', 'runs'] as const;
const open = () => new StorageService(prefix, prefix);

class MemoryStorage implements Storage {
  readonly rows = new Map<string, string>();
  private fault?: { key: string; silent: boolean };
  get length() { return this.rows.size; }
  clear() { this.rows.clear(); }
  key(index: number) { return [...this.rows.keys()][index] ?? null; }
  getItem(name: string) { return this.rows.get(name) ?? null; }
  failOnce(name: string, silent = false) { this.fault = { key: key(name), silent }; }
  private allow(name: string) {
    if (this.fault?.key !== name) return true;
    const { silent } = this.fault;
    this.fault = undefined;
    if (silent) return false;
    throw new DOMException('Synthetic failure on ' + name, 'QuotaExceededError');
  }
  setItem(name: string, value: string) { if (this.allow(name)) this.rows.set(name, String(value)); }
  removeItem(name: string) { if (this.allow(name)) this.rows.delete(name); }
}

function file(id: string): BackupExportData {
  const p = profile({ id, currentDay: 2 });
  return {
    app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: 5000, profiles: [p],
    sessions: [completeSession(p, 1, 1, 1000)],
    activeSessions: [createWorkoutSession(p, getDayPrescription(1, 2, p), 3000)],
    runs: [{
      runId: 'run-' + id, profileId: id, source: 'manual', startTime: 100,
      durationSeconds: 250, distanceMeters: 750, distanceUnit: 'km', runType: 'easy',
      createdTime: 400, updatedTime: 400,
    }],
  };
}

async function fixture() {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  const db = open();
  const result = await db.importBackup(JSON.stringify(file('first')));
  assert.equal(result.success, true, result.message);
  const original = new Map(storage.rows);
  assert.equal(await db.hasImportUndo(), false);
  const replacement = await db.importBackup(JSON.stringify(file('second')), 'replace-all');
  assert.equal(replacement.success, true, replacement.message);
  assert.equal(await open().hasImportUndo(), true);
  return { db, storage, original };
}

for (const action of ['replace', 'undo'] as const) {
  test(action + ' rolls back every failed write and retains the previous undo copy across restart', async () => {
    const { db, storage, original } = await fixture();
    const before = new Map(storage.rows);
    const next = JSON.stringify(file('third'));
    for (const name of [undo, ...collections]) {
      // Exercise thrown storage errors and writes that silently fail read-back verification.
      for (const silent of [false, true]) {
        storage.failOnce(name, silent);
        const operation = action === 'replace' ? db.importBackup(next, 'replace-all') : db.undoImport();
        await assert.rejects(operation, silent ? /verify/i : { name: 'QuotaExceededError' }, name);
        assert.deepEqual(storage.rows, before, name);
        assert.equal(await open().hasImportUndo(), true);
      }
    }
    assert.equal((await open().undoImport()).success, true);
    assert.deepEqual(storage.rows, original);
    assert.equal(await db.hasImportUndo(), false);
    assert.equal((await db.undoImport()).success, false);
    assert.deepEqual(storage.rows, original);
  });
}

test('reset removes all import and recovery records for this app only', async () => {
  const { db, storage } = await fixture();
  storage.setItem(key('demoSessions'), '[]');
  storage.setItem(key('quarantine'), '[]');
  storage.setItem('other_profiles', 'untouched');
  await db.resetAll();
  assert.deepEqual([...storage.rows], [['other_profiles', 'untouched']]);
  assert.equal(await open().hasImportUndo(), false);
  assert.equal((await open().undoImport()).success, false);
});

test('approval for replacement expires if another service changes a draft, even at the same timestamp', async () => {
  const { db, storage } = await fixture();
  const incoming = file('second');
  incoming.profiles[0].name = 'Incoming';
  const text = JSON.stringify(incoming);
  const before = new Map(storage.rows);
  const conflict = await db.importBackup(text);
  assert.equal(conflict.success, false);
  assert.ok(conflict.replace);
  assert.deepEqual(storage.rows, before);
  const other = open();
  const draft = (await other.getActiveSession('second'))!;
  const edited = { ...draft, note: 'Saved while the confirmation was visible' };
  await other.saveActiveSession(edited, draft);
  const updated = new Map(storage.rows);
  const stale = await conflict.replace();
  assert.equal(stale.success, false);
  assert.match(stale.message, /changed/i);
  assert.deepEqual(storage.rows, updated);
  const retried = await db.importBackup(text);
  assert.ok(retried.replace);
  assert.equal((await retried.replace()).success, true);
  assert.equal((await open().getProfiles())[0].name, 'Incoming');
  assert.equal((await open().undoImport()).success, true);
  assert.deepEqual(await open().getActiveSession('second'), edited);
});

test('corrupt local history blocks normal export and replacement while retaining raw recovery and undo', async () => {
  const { db, storage } = await fixture();
  const damaged = file('second').sessions;
  damaged[0].exercises[0].sets.pop();
  storage.setItem(key('sessions'), JSON.stringify(damaged));
  const before = new Map(storage.rows);
  await assert.rejects(db.exportBackup(), /restorable backup/i);
  await assert.rejects(db.importBackup(JSON.stringify(file('third')), 'replace-all'), /restorable backup/i);
  assert.deepEqual(JSON.parse(await db.exportRaw()).sessions, JSON.parse(JSON.stringify(damaged)));
  assert.deepEqual(storage.rows, before);
  assert.equal(await db.hasImportUndo(), true);
});

test('export waits for queued workout and profile edits and excludes the local undo copy', async () => {
  const { db } = await fixture();
  const draft = (await db.getActiveSession('second'))!;
  const p = (await db.getProfiles())[0];
  const row = draft.exercises[0];
  const logged = logSet(draft, row.slotId, row.sets[0].setId, 8, 127.5, 1, draft.updatedTime);
  const latest = { ...logged, note: 'Queued note' };
  const updated = { ...p, name: 'Queued name' };
  const writes = [
    db.saveActiveSession(logged, draft),
    db.saveActiveSession(latest, logged),
    db.saveProfile(updated),
  ];
  const text = await db.exportBackup();
  await Promise.all(writes);
  const exported = JSON.parse(text);
  assert.deepEqual(exported.profiles, [updated]);
  assert.deepEqual(exported.activeSessions, JSON.parse(JSON.stringify([latest])));
  assert.ok(!text.includes('"first"'));
  const restored = new StorageService('clean', 'clean');
  assert.equal((await restored.importBackup(text)).success, true);
  assert.deepEqual(await restored.getActiveSession('second'), exported.activeSessions[0]);
  assert.equal(await restored.hasImportUndo(), false);
});

test('noncolliding merge keeps both profiles and their rows, rolls back failures and leaves undo untouched', async () => {
  const { db, storage } = await fixture();
  const before = new Map(storage.rows);
  const incoming = JSON.stringify(file('third'));
  for (const name of collections) {
    storage.failOnce(name);
    await assert.rejects(db.importBackup(incoming), { name: 'QuotaExceededError' });
    assert.deepEqual(storage.rows, before, name);
  }
  assert.equal((await db.importBackup(incoming)).success, true);
  const after = JSON.parse(await open().exportBackup());
  for (const name of collections) {
    assert.deepEqual(after[name].map((row: { id?: string; profileId?: string }) => row.profileId ?? row.id), ['second', 'third']);
    assert.deepEqual(after[name][0], JSON.parse(before.get(key(name))!)[0]);
  }
  assert.equal(storage.getItem(key(undo)), before.get(key(undo)));
});

test('undo validates old plain JSON copies, migrates v2 once and leaves malformed copies untouched', async () => {
  const { db, storage } = await fixture();
  const old = { ...file('legacy'), version: 2, runs: undefined };
  storage.setItem(key(undo), JSON.stringify({ ...old, profiles: [] }));
  const before = new Map(storage.rows);
  assert.equal((await db.undoImport()).success, false);
  assert.deepEqual(storage.rows, before);
  storage.setItem(key(undo), JSON.stringify(old));
  assert.equal((await open().undoImport()).success, true);
  const restored = JSON.parse(await db.exportBackup());
  assert.equal(restored.version, SCHEMA_VERSION);
  assert.equal(restored.profiles[0].id, 'legacy');
  assert.deepEqual(restored.sessions, JSON.parse(JSON.stringify(old.sessions)));
  assert.deepEqual(restored.activeSessions, JSON.parse(JSON.stringify(old.activeSessions)));
  assert.deepEqual(restored.runs, []);
  assert.equal(storage.getItem(key(undo)), null);
  assert.equal(await open().hasImportUndo(), false);
});
