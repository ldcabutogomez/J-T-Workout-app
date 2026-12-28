// Run with node tests/browser-realignment.mjs after building the app without a sync backend.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { origin, stopPreview, waitForPreview, assertNoHorizontalClipping } from './browserHelpers.mjs';

register();
const { completeSession, profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const schedule = { anchor: '2026-12-14', days: [0, 1, 3, 4], moves: { W2D2: '2026-12-09' } };
const mine = profile({
  id: 'fixture-a', name: 'Rowan', gender: 'female', currentWeek: 4, currentDay: 2, schedule,
  variationTrainingMaxes: { 'front-squat:1': 120.25 }, block2ConfirmedAt: 42, cycleId: 'c2',
  exerciseSwaps: { 'test::slot': 'hip-thrust' }, unlockedBadges: [{ id: 'test', unlockedAt: 43 }],
  lowerAccessories: [{ exerciseId: 'hip-thrust', day: 1, sets: 3, reps: 11, load: 75.5, unit: 'lb', notation: 'barbell_total' }],
});
const other = profile({
  id: 'fixture-b', name: 'Kai', gender: 'male', unit: 'kg', equipmentIncrement: 2.5, schemaVersion: 6,
  schedule: { anchor: '2026-11-30', days: [1, 2, 4, 6], moves: {} },
});
const when = Date.parse('2026-11-18T18:00Z');
const fixture = {
  profiles: [mine, other],
  sessions: [
    { ...completeSession(mine, 1, 1, when), note: 'Keep this note' },
    completeSession({ ...mine, cycleId: 'c1' }, 1, 2, when - 86400000),
    completeSession(other, 1, 1, when),
  ],
  activeSessions: [createWorkoutSession(other, getDayPrescription(1, 2, other), when)],
  runs: [], demoSessions: [],
};

const dir = mkdtempSync(join(tmpdir(), 'jnt-realignment-'));
const launch = async () => {
  const context = await chromium.launchPersistentContext(dir, {
    headless: true, viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'America/New_York',
    args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1', '--disable-background-networking'],
  });
  context.setDefaultTimeout(6000);
  await context.clock.setFixedTime(new Date('2026-11-29T16:00:00Z'));
  return context;
};
let context;
let page;
const button = name => page.getByRole('button', { name, exact: true });
const tap = name => button(name).tap();
const diagnostic = async name => {
  if (process.env.JNT2_EVIDENCE) await page.screenshot({ path: join(process.env.JNT2_EVIDENCE, 'recovery-' + name + '.png') });
};
const read = () => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open('JackedAndTan2_LocalDB');
  open.onsuccess = () => {
    const database = open.result;
    const stores = ['profiles', 'sessions', 'activeSessions', 'runs', 'demoSessions'];
    const tx = database.transaction(stores);
    const state = {};
    for (const name of stores) {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => { state[name] = req.result; };
    }
    tx.oncomplete = () => { database.close(); resolve(state); };
    tx.onabort = () => reject(tx.error);
  };
  open.onerror = () => reject(open.error);
}));
const preview = async (undo = false, date) => {
  await tap(undo ? 'Undo realignment' : 'Realign Training Schedule');
  if (date) {
    await page.getByLabel('On a selected date').check();
    await page.getByLabel('Resume date').fill(date);
  }
  assert.equal(await button('Preview changes').isDisabled(), true);
  await page.getByLabel(/I verified/).check();
  await tap('Preview changes');
  await page.getByText(/Local backup verified/).waitFor();
};

try {
  await waitForPreview();
  context = await launch();
  page = context.pages()[0];
  await page.addInitScript(data => {
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', 'yes');
    localStorage.setItem('jnt2_locked_profile', 'fixture-a');
    const req = indexedDB.open('JackedAndTan2_LocalDB', 3);
    req.onupgradeneeded = () => {
      for (const [name, records] of Object.entries(data)) {
        const keyPath = name === 'profiles' ? 'id' : name === 'activeSessions' ? 'profileId' : name === 'runs' ? 'runId' : 'sessionId';
        const store = req.result.createObjectStore(name, { keyPath });
        for (const item of records) store.put(item);
      }
    };
    req.onsuccess = () => req.result.close();
  }, fixture);
  await page.goto(origin);
  await tap('Settings');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const before = await read();
  assert.equal(before.profiles[0].schemaVersion, undefined);
  await preview(false, '2026-12-01');
  await page.getByText('Proposed date · 2026-12-01').waitFor();
  await tap('Cancel');
  assert.deepEqual(await read(), before);
  console.log('PASS selected-date preview, v3 upgrade and cancellation');
  await preview();
  await page.getByText('Proposed date · 2026-11-29').waitFor();
  await diagnostic('preview');
  for (const [width, height] of [[320, 640], [844, 390], [1366, 900], [683, 450]]) {
    await page.setViewportSize({ width, height });
    await assertNoHorizontalClipping(page, String(width));
    assert.ok(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // A confirmation cannot outlive a change in local day or device owner.
  await page.evaluate(() => localStorage.setItem('jnt2_locked_profile', 'fixture-b'));
  await tap('Confirm realignment');
  await page.getByText(/Confirm who uses this phone/).waitFor();
  assert.deepEqual(await read(), before);
  await page.evaluate(() => localStorage.setItem('jnt2_locked_profile', 'fixture-a'));
  await context.clock.setFixedTime(new Date('2026-11-30T16:00:00Z'));
  await tap('Confirm realignment');
  await page.getByText(/calendar changed/).waitFor();
  assert.deepEqual(await read(), before);
  await context.clock.setFixedTime(new Date('2026-11-29T16:00:00Z'));
  // Another window might have overwritten the verified preview or started a draft.
  const mutate = action => page.evaluate(action => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const database = open.result;
      const tx = database.transaction(['scheduleRecovery', 'activeSessions'], 'readwrite');
      const store = tx.objectStore('scheduleRecovery');
      const drafts = tx.objectStore('activeSessions');
      if (action === 'tamper') {
        const key = ['preview', 'fixture-a'];
        const query = store.get(key);
        query.onsuccess = () => {
          const copy = query.result;
          copy.profile.trainingMaxes.squat++;
          store.put(copy, key);
        };
      } else if (action === 'start') {
        const query = drafts.get('fixture-b');
        query.onsuccess = () => drafts.put({ ...query.result, profileId: 'fixture-a', sessionId: 'test-only' });
      } else drafts.delete('fixture-a');
      tx.oncomplete = () => { database.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), action);
  await mutate('start');
  await tap('Confirm realignment');
  await page.getByText(/draft has been kept/).waitFor();
  assert.equal((await read()).activeSessions.length, 2);
  await mutate('end');
  await mutate('tamper');
  await tap('Confirm realignment');
  await page.getByText(/calendar changed/).waitFor();
  assert.deepEqual(await read(), before);
  await tap('Cancel');
  await preview();
  console.log('PASS stale owner, midnight, concurrent draft and tampered preview refusal');
  // Inject a different load into the actual write. The readback check must abort the transaction.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (row, ...args) {
      if (this.name === 'profiles') {
        IDBObjectStore.prototype.put = original;
        return original.call(this, { ...row, trainingMaxes: { ...row.trainingMaxes, squat: 0 } }, ...args);
      }
      return original.call(this, row, ...args);
    };
  });
  await tap('Confirm realignment');
  await page.getByText(/rolled back/).waitFor();
  assert.equal(await page.getByText(/Schedule saved/).count(), 0);
  assert.deepEqual(await read(), before);
  await diagnostic('rollback');
  console.log('PASS rollback on weight mismatch and narrow, landscape, desktop and reflow viewport checks');

  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (row, ...args) {
      const request = original.call(this, row, ...args);
      if (this.name === 'profiles') {
        IDBObjectStore.prototype.put = original;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
  await tap('Confirm realignment');
  await page.getByText(/Local storage could not save/).waitFor();
  assert.deepEqual(await read(), before);
  console.log('PASS IndexedDB abort leaves raw records intact');
  await tap('Confirm realignment');
  await page.getByText(/Schedule saved and verified/).waitFor();
  const after = await read();
  const changed = after.profiles[0];
  assert.equal(changed.currentWeek, 1);
  assert.equal(changed.currentDay, 2);
  assert.equal(changed.schedule.moves.W1D2, '2026-11-29');
  assert.equal(changed.schedule.moves.W2D2, '2026-12-09');
  const expected = structuredClone(before);
  Object.assign(expected.profiles[0], { currentWeek: 1, currentDay: 2, schedule: changed.schedule });
  assert.deepEqual(after, expected);
  await tap('Today');
  await page.getByText(/Week 1 of 12 · Day 2 of 4/).waitFor();
  await diagnostic('today');
  await tap('Program');
  await page.getByText(/Program week 1/).first().waitFor();
  await diagnostic('program');
  await context.close();

  context = await launch();
  page = context.pages()[0];
  await context.setOffline(true);
  await page.goto(origin);
  await page.getByText(/Week 1 of 12 · Day 2 of 4/).waitFor();
  assert.deepEqual(await read(), after);
  await tap('Settings');
  const download = page.waitForEvent('download');
  await tap('Export');
  const saved = await download;
  const exported = await saved.path();
  const undoImport = button('Undo last replace-all import');
  page.on('dialog', d => d.accept());
  const importExported = async () => {
    await page.locator('input[accept*="json"]').setInputFiles(exported);
    await page.getByText(/Imported 2 profiles/).waitFor();
  };

  // Replacing even identical records must retire the old schedule undo.
  await button('Undo realignment').waitFor();
  await importExported();
  await button('Undo realignment').waitFor({ state: 'detached' });
  await undoImport.tap();
  await page.getByText('Previous local workouts and settings restored.').waitFor();
  await undoImport.waitFor({ state: 'detached' });
  assert.deepEqual(await read(), after);
  await preview(true);
  await tap('Confirm undo');
  await page.getByText('Previous schedule restored.').waitFor();
  assert.deepEqual(await read(), before);
  console.log('PASS identical backup retires schedule undo, undoing the import restores that option and both undos restore exact rows');
  console.log('PASS offline correction, exact preserved rows across browser restart, Today, Program and durable undo');

  await importExported();
  const restored = await read();
  assert.deepEqual(restored.profiles[0].schedule, changed.schedule);
  assert.deepEqual(restored.profiles[0].lowerAccessories, mine.lowerAccessories);
  assert.deepEqual(restored.sessions, JSON.parse(JSON.stringify(after.sessions)));
  assert.equal(await button('Undo realignment').count(), 0);
  await tap('Switch who uses this phone');
  await page.getByRole('button', { name: /Kai/ }).tap();
  await page.getByText('Workout in progress').waitFor();
  await tap('Settings');
  assert.equal(await button('Realign Training Schedule').isDisabled(), true);
  assert.deepEqual((await read()).activeSessions, restored.activeSessions);
  console.log('PASS backup restore, partner isolation and active draft guard');
} catch (error) {
  if (page && !page.isClosed()) {
    console.warn(await page.getByRole('alert').allTextContents());
    await diagnostic('failure');
  }
  throw error;
} finally {
  await context?.close();
  await stopPreview();
  rmSync(dir, { recursive: true, force: true });
}
