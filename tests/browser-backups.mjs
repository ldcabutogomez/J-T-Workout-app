// Synthetic file round-trips against an offline production build. Each install has fresh storage.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { completeSession, profile } = await import('./helpers.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const when = Date.parse('2026-10-02T12:00:00Z');
const owner = profile({
  id: 'offline-owner', name: 'Training fixture', gender: 'female', currentDay: 2,
  schedule: { anchor: '2026-10-05', days: [0, 1, 3, 4], moves: {} },
  lowerAccessories: [{ exerciseId: 'hip-thrust', day: 3, sets: 2, reps: 10, load: 70, unit: 'lb', notation: 'barbell_total' }],
});
const original = { ...completeSession(owner, 1, 1, when), advancedAt: when + 2, note: 'Synthetic history' };
const fixture = {
  app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: when + 3, profiles: [owner],
  sessions: [original], activeSessions: [],
  runs: [{ runId: 'practice', profileId: owner.id, startTime: when, durationSeconds: 1030, distanceMeters: 2900,
    distanceUnit: 'km', runType: 'easy', source: 'manual', createdTime: when, updatedTime: when }],
};
const invalid = structuredClone(fixture);
invalid.sessions[0].exercises = [];

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const errors = [];
let browser, page;
const button = name => page.getByRole('button', { name, exact: true });
const tap = name => button(name).tap();
const file = data => page.locator('input[accept*="json"]').setInputFiles({
  name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data)),
});
const install = async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce', timezoneId: 'America/New_York',
  });
  context.setDefaultTimeout(7000);
  await context.clock.setFixedTime(new Date('2026-10-05T15:00:00Z'));
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(origin);
  await button('Import existing backup').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
};
const read = () => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open('JackedAndTan2_LocalDB');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const database = open.result;
    const stores = ['profiles', 'sessions', 'activeSessions', 'runs', 'scheduleRecovery'];
    const tx = database.transaction(stores);
    const result = {};
    for (const name of stores) {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => { result[name] = req.result; };
    }
    tx.oncomplete = () => { database.close(); resolve(result); };
    tx.onabort = () => reject(tx.error);
  };
}));
const download = async () => {
  const ready = page.waitForEvent('download');
  await tap('Export');
  return readFile(await (await ready).path());
};
const fault = (store, mode) => page.evaluate(({ store, mode }) => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name !== store || !this.transaction.objectStoreNames.contains('runs')) return put.apply(this, args);
    IDBObjectStore.prototype.put = put;
    if (mode === 'wrong') args[0] = { ...args[0], unexpected: 'must cause verification failure' };
    if (mode === 'quota') throw new DOMException('Synthetic quota fault', 'QuotaExceededError');
    const request = put.apply(this, args);
    if (mode === 'abort') request.addEventListener('success', () => this.transaction.abort());
    return request;
  };
}, { store, mode });
const alert = pattern => page.getByRole('alert').filter({ hasText: pattern }).first().waitFor();
const undo = 'Undo last replace-all import';

try {
  browser = await chromium.launch({ args: [
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1', '--disable-background-networking',
  ] });
  await install();
  const empty = await read();
  await file(invalid);
  await alert(/completed session/);
  assert.deepEqual(await read(), empty);
  await file(fixture);
  await tap('Progress');
  await page.getByRole('button', { name: /Week 1 · Day 1/ }).first().tap();
  await tap('Edit without advancing');
  const squat = page.locator('[data-date="d1-t1-primary"]');
  await squat.getByRole('button', { name: /Squat/ }).first().tap();
  await squat.getByRole('button', { name: 'Undo set 1', exact: true }).tap();
  await squat.locator('input[step="5"]').first().fill('145');
  await squat.getByRole('button', { name: 'Log set' }).first().tap();
  await squat.getByRole('button', { name: 'Undo set 1', exact: true }).waitFor();
  await page.getByText('Saved on this device', { exact: true }).waitFor();
  await tap('Settings');
  const bytes = await download();
  const exported = JSON.parse(bytes);
  assert.deepEqual(Object.keys(exported).sort(), Object.keys(fixture).sort());
  assert.deepEqual(exported.sessions, JSON.parse(JSON.stringify(fixture.sessions)));
  assert.equal(exported.activeSessions[0].isEditingCompleted, true);
  assert.equal(exported.activeSessions[0].exercises[0].sets[0].load, 145);
  await page.context().close();

  await install();
  await file(bytes);
  await page.getByText('Editing completed history').waitFor();
  await page.reload();
  await page.getByText('Editing completed history').waitFor();
  const restored = await read();
  for (const name of ['profiles', 'sessions', 'activeSessions', 'runs']) assert.deepEqual(restored[name], exported[name]);
  await tap('Discard draft');
  await button('Start workout').waitFor();
  const discarded = await read();
  assert.deepEqual(discarded, { ...restored, activeSessions: [] });
  console.log('PASS first-run rejects corrupt input, restores a real exported edit offline, retains the original on discard');

  await tap('Settings');
  await file(bytes);
  await page.getByText(/Imported 1 profile/).waitFor();
  await button(undo).waitFor();
  const replaced = await read();
  assert.deepEqual(replaced.activeSessions, exported.activeSessions);
  assert.equal(replaced.scheduleRecovery.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(await download())).sort(), Object.keys(fixture).sort());
  await file(invalid);
  await alert(/completed session/);
  assert.deepEqual(await read(), replaced);
  for (const [store, mode, message] of [
    ['scheduleRecovery', 'wrong', /pre-import copy/],
    ['sessions', 'wrong', /Verification failed/],
    ['activeSessions', 'quota', /Synthetic quota fault/],
    ['runs', 'abort', /abort|interrupted/i],
  ]) {
    await fault(store, mode);
    await file(bytes);
    await alert(message);
    assert.deepEqual(await read(), replaced, store + ' ' + mode);
  }
  await fault('sessions', 'quota');
  await tap(undo);
  await alert(/Synthetic quota fault/);
  assert.deepEqual(await read(), replaced);
  await page.reload();
  await tap('Settings');
  await tap(undo);
  await page.getByText('Previous local workouts and settings restored.').waitFor();
  await button(undo).waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), discarded);
  console.log('PASS invalid file, incorrect writes, quota faults, and abort after successful put preserve data and previous Undo');

  await file(bytes);
  await page.getByText(/Imported 1 profile/).waitFor();
  await tap('Today');
  await tap('Save edits');
  await button('Start workout').waitFor();
  await tap('Settings');
  const saved = JSON.parse(await download());
  assert.equal(saved.sessions.length, 1);
  assert.equal(saved.activeSessions.length, 0);
  for (const key of ['sessionId', 'profileId', 'completedTime', 'advancedAt', 'note']) assert.equal(saved.sessions[0][key], original[key]);
  assert.equal(saved.sessions[0].exercises[0].sets[0].load, 145);
  assert.equal(saved.profiles[0].currentDay, 2);
  assert.deepEqual(saved.profiles[0].lowerAccessories, owner.lowerAccessories);
  assert.deepEqual(saved.runs, fixture.runs);
  console.log('PASS saving the restored edit updates one historical row, retaining position, original date, runs and preferences');

  // Simulate a damaged row already on disk. Export must fail before a download or backup reminder update.
  await page.evaluate(row => new Promise((resolve, reject) => {
    localStorage.removeItem('jnt2_last_backup_at');
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const tx = open.result.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').put(row);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), invalid.sessions[0]);
  let downloads = 0;
  page.on('download', () => downloads++);
  await tap('Export');
  await page.getByText(/Could not create a restorable backup/).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_last_backup_at')), null);
  assert.equal(downloads, 0);
  assert.deepEqual(errors, []);
  console.log('PASS damaged local history cannot trigger a download or a false last-backup date');
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-1250), errors);
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
