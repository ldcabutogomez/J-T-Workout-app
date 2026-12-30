// Native IndexedDB, two synthetic owners and temporary browser contexts. No remote services.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const { deliveryKey, queuePosts } = await import('../src/sync/activityDelivery.ts');

const now = Date.parse('2026-12-28T14:00:00Z');
const owners = ['Casey', 'Jamie'].map(name => profile({
  id: 'recovery-' + name, name, gender: 'female', tone: 'off', soundEnabled: false, hapticsEnabled: false,
  schedule: { anchor: '2026-12-28', days: [0, 1, 3, 4], moves: {} },
}));
const backup = (profiles, data = {}) => ({
  app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: now, profiles, activeSessions: [], sessions: [], runs: [], ...data,
});
const draft = owner => createWorkoutSession(owner, getDayPrescription(1, owner.currentDay, owner), now - 60000);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tap = (page, name) => button(page, name).tap();
const load = page => page.locator('.log-set[data-current=true]').getByLabel('Load (lb)', { exact: true });
const upload = (page, data) => page.locator('input[accept*="json"]').setInputFiles({
  name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
});
async function download(page, name) {
  const ready = page.waitForEvent('download');
  await tap(page, name);
  return JSON.parse(await readFile(await (await ready).path(), 'utf8'));
}
async function choose(page, owner) {
  await page.getByRole('button', { name: new RegExp(owner.name) }).tap();
  await page.getByLabel('Signed in as ' + owner.name).waitFor({ state: 'attached' });
}

// Corrupt one profile without passing it through the app's normal write checks.
function records(page, damage = false) {
  return page.evaluate(damage => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const names = ['profiles', 'activeSessions', 'sessions', 'runs'];
      const tx = db.transaction(names, damage ? 'readwrite' : 'readonly');
      const rows = {};
      for (const name of names) {
        const store = tx.objectStore(name);
        const request = store.getAll();
        request.onsuccess = () => {
          rows[name] = request.result;
          if (damage && name === 'profiles') store.put({ ...rows.profiles[0], equipmentIncrement: 0 });
        };
      }
      tx.oncomplete = () => resolve(rows);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  }), damage);
}

const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const proxy = 'http://127.0.0.1:1';
let browser;
const errors = [];
async function install(data, confirm = () => true) {
  const context = await browser.newContext({
    hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
    serviceWorkers: 'block', timezoneId: 'America/New_York',
  });
  context.setDefaultTimeout(10000);
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  context.on('weberror', event => errors.push(event.error().message));
  context.on('dialog', dialog => confirm(dialog.message()) ? dialog.accept() : dialog.dismiss());
  const page = await context.newPage();
  await page.goto(origin);
  await button(page, 'Import existing backup').waitFor();
  await upload(page, data);
  if (data.profiles.length > 1) await choose(page, data.profiles[0]);
  else await page.getByLabel('Signed in as ' + data.profiles[0].name).waitFor({ state: 'attached' });
  return { context, page };
}

try {
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });

  {
    const { context, page } = await install(backup(owners));
    const settings = await context.newPage();
    await settings.goto(origin);
    await tap(settings, 'Settings');
    const goal = settings.getByLabel('Weekly session goal');
    assert.equal(await goal.inputValue(), '4');
    await page.bringToFront();
    await tap(page, 'Skip');
    await page.getByText('Skipped workout recorded.').waitFor();
    const advanced = await records(page);
    assert.equal(advanced.profiles[0].currentDay, 2);
    await settings.bringToFront();
    await goal.selectOption('5');
    await goal.locator('option[value="5"]:checked').waitFor({ state: 'attached' });
    await tap(settings, 'Today');
    await tap(settings, 'Start workout');
    await load(settings).waitFor();
    const current = await records(settings);
    assert.deepEqual(current.profiles, [{ ...advanced.profiles[0], weeklyGoalSessions: 5 }, advanced.profiles[1]]);
    assert.deepEqual(current.sessions, advanced.sessions);
    assert.deepEqual(current.sessions.map(row => [row.status, row.day]), [['skipped', 1]]);
    assert.deepEqual(current.activeSessions.map(row => [row.profileId, row.day]), [[owners[0].id, 2]]);
    await context.close();
    console.log('PASS stale Settings merge preserves a skip, starts the next day and leaves the other lifter unchanged');
  }
  {
    const warnings = [];
    const { context, page } = await install(backup(owners, { activeSessions: owners.map(draft) }), message => {
      if (!message.includes('Replace all profiles')) return true;
      warnings.push(message);
      return warnings.length === 2; // Cancel once before granting permission.
    });
    const before = await records(page);
    await load(page).fill('155');
    await tap(page, 'Settings');
    await tap(page, 'Switch who uses this phone');
    await choose(page, owners[1]);
    assert.equal(await load(page).inputValue(), '160');
    await load(page).fill('115');
    const key = deliveryKey('fixture', owners[1].id, 'demo-account');
    const queue = queuePosts({}, [{
      sourceId: 'r:fixture', kind: 'run', createdAt: now,
      summary: { kind: 'run', title: 'Run', duration: '24 min', distance: '3 mi', pace: '8 min/mi', wrap: 'LOCAL_CAPTION' },
    }]);
    await page.evaluate(({ key, queue }) => localStorage.setItem(key, JSON.stringify(queue)), { key, queue });
    const delivery = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    await tap(page, 'Settings');
    const exported = await download(page, 'Export');
    assert.deepEqual(exported.activeSessions, JSON.parse(JSON.stringify(before.activeSessions)));
    assert.doesNotMatch(JSON.stringify(exported), /LOCAL_CAPTION|jnt2_pending|jnt2_activity_delivery/);
    await upload(page, exported);
    await page.getByRole('alert').filter({ hasText: /Import stopped/ }).waitFor();
    assert.match(warnings[0], /Unlogged inputs/);
    assert.match(warnings[0], /Queued Activity/);
    assert.deepEqual(await delivery(), JSON.parse(JSON.stringify(queue)));
    assert.deepEqual(await records(page), before);
    await upload(page, exported);
    await page.getByText(/Imported 2 profiles/).waitFor();
    assert.equal(warnings[1], warnings[0]);
    assert.equal(await delivery(), null);
    await page.reload();
    assert.equal(await load(page).inputValue(), '160');
    await load(page).fill('140');
    await tap(page, 'Settings');
    const undo = 'Undo last replace-all import';
    await tap(page, undo);
    await page.getByText(/Finish or discard new unlogged inputs/).waitFor();
    await tap(page, 'Today');
    assert.equal(await load(page).inputValue(), '140');
    await tap(page, 'Reset edit');
    await tap(page, 'Settings');
    await tap(page, undo);
    await page.getByText('Previous local workouts and settings restored.').waitFor();
    await page.reload();
    assert.equal(await load(page).inputValue(), '115');
    assert.deepEqual(await delivery(), { 'r:fixture': { state: 'unconfirmed' } });
    await tap(page, 'Settings');
    await tap(page, 'Switch who uses this phone');
    await choose(page, owners[0]);
    assert.equal(await load(page).inputValue(), '155');
    assert.deepEqual(await records(page), before);
    await context.close();
    console.log('PASS cancel, replace and Undo protect both lifters’ pending weights, block newer input loss and revoke queued post permission');
  }
  {
    const owner = { ...owners[0], currentDay: 2 };
    const { context, page } = await install(backup([owner], {
      sessions: [completeSession(owner, 1, 1, now - 3600000)], activeSessions: [draft(owner)],
      runs: [{ runId: 'local', profileId: owner.id, startTime: now, durationSeconds: 1800, distanceMeters: 5000,
        distanceUnit: 'km', runType: 'easy', source: 'manual', createdTime: now, updatedTime: now }],
    }));
    const before = await records(page, true);
    const broken = await records(page);
    const recovery = page.getByRole('heading', { name: "Can't open your data" });
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await recovery.waitFor();
      assert.equal(await button(page, 'Create my profile').count(), 0);
    }
    const raw = await download(page, 'Save a copy of my data');
    assert.equal(raw.raw, true);
    assert.equal(raw.quarantine.length, 1);
    for (const name of Object.keys(broken)) assert.deepEqual(raw[name], JSON.parse(JSON.stringify(broken[name])));
    await upload(page, backup([owners[1]]));
    await page.getByText(/all the original profile IDs/).waitFor();
    assert.deepEqual(await records(page), broken);
    await upload(page, backup([owner]));
    await load(page).waitFor();
    await page.reload();
    await load(page).waitFor();
    assert.deepEqual(await records(page), before);
    await context.close();
    console.log('PASS damaged owner, deduplicated quarantine, emergency export, rejected ID mismatch and profile-only repair with draft, history and run intact');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
