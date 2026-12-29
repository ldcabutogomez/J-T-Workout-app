// Local production preview only. Each run gets fresh records and caches.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const server = await preview({ configFile: false, build: { outDir: process.env.JNT2_TEST_DIST || 'dist' }, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({ args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 320, height: 690 } });
  context.setDefaultTimeout(10000);
  const errors = [];
  let manifest = 'live';
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith('/version.json') && manifest !== 'live') {
      return route.fulfill({ json: manifest === 'invalid' ? {} : { build: manifest } });
    }
    return route.continue();
  });
  const owner = profile({ id: 'status-lifter', name: 'Avery', gender: 'female', currentDay: 2 });
  const session = JSON.parse(JSON.stringify(completeSession(owner, 1, 1)));
  const run = { runId: 'saved-run', profileId: owner.id, startTime: 500, durationSeconds: 250, distanceMeters: 750,
    distanceUnit: 'km', runType: 'easy', source: 'manual', createdTime: 500, updatedTime: 500 };
  await context.addInitScript(({ owner, session, run }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', owner.id);
    const request = indexedDB.open('JackedAndTan2_LocalDB', 4);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('profiles', { keyPath: 'id' }).put(owner);
      request.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      request.result.createObjectStore('sessions', { keyPath: 'sessionId' }).put(session);
      request.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      request.result.createObjectStore('runs', { keyPath: 'runId' }).put(run);
      request.result.createObjectStore('scheduleRecovery');
    };
    request.onsuccess = () => request.result.close();
  }, { owner, session, run });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const card = page.getByRole('region', { name: 'System status' });
  const verify = async file => {
    const chooser = page.waitForEvent('filechooser');
    await button('Verify backup file').click();
    await (await chooser).setFiles(file);
  };
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForFunction(() => navigator.serviceWorker.controller != null);
  await button('Settings').waitFor();
  const migrated = await page.evaluate(id => new Promise((resolve, reject) => {
    const request = indexedDB.open('JackedAndTan2_LocalDB');
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['sessions', 'runs']);
      const rows = ['sessions', 'runs'].map(name => tx.objectStore(name).index('owner').getAll(id));
      tx.oncomplete = () => {
        db.close();
        resolve(rows.map(row => row.result));
      };
      tx.onabort = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  }), owner.id);
  assert.deepEqual(migrated, [[session], [run]], 'offline v4 rows survive creation of owner indexes');
  await page.evaluate(() => {
    window.fullReads = [];
    const read = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (['sessions', 'runs'].includes(this.name)) window.fullReads.push(this.name);
      return read.apply(this, args);
    };
  });
  await button('Settings').click();
  await card.getByText('All app files cached').waitFor();
  await card.getByText(/^Readable/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.fullReads), [], 'opening Settings never reads full history');
  await button('Validate local records').click();
  await card.getByText(/^Validated/).waitFor();
  assert.equal(await page.evaluate(() => caches.has('jnt2-wallpapers-v1')), false, 'Offline readiness is independent of optional photos');
  await card.getByText(/Up to date/).waitFor();
  const version = (await context.request.get(origin + '/version.json'));
  const { build } = await version.json();
  assert.equal(await card.getByText(build, { exact: true }).count(), 2);
  assert.equal(await card.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);

  const download = page.waitForEvent('download');
  await button('Export').click();
  const backup = await download;
  const file = await backup.path();
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_verified_backup')), null);
  await verify({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await card.getByText(/Choose a complete/).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_verified_backup')), null);
  await verify(file);
  await card.getByText('Verified against the current records.').waitFor();
  assert.ok(await page.evaluate(() => Number(localStorage.getItem('jnt2_verified_backup')) > 0));
  await page.getByLabel('Weekly session goal').selectOption('5');
  await card.getByText(/Changed since verification/).waitFor();
  assert.equal(await card.getByText('Verified against the current records.').count(), 0);
  await verify(file);
  await card.getByText(/records differ from this device/).waitFor();
  console.log('PASS offline v4 upgrade, indexed history, cheap Settings open and revision-bound verification');
  console.log('PASS installed build, active cache, narrow status, damaged backup and local export verification');

  manifest = 'invalid';
  await button('Check for updates').click();
  await card.getByText(/Check failed/).waitFor();
  assert.equal(await card.getByText(/Up to date/).count(), 0);
  await page.evaluate(async () => {
    const key = (await caches.keys()).find(name => name.startsWith('jnt2-app-'));
    const cache = await caches.open(key);
    if (!await cache.delete('./icons/icon-192.png', { ignoreVary: true })) throw new Error('Missing test icon');
  });
  await context.setOffline(true);
  await page.reload();
  await button('Settings').click();
  await card.getByText('Missing cached files').waitFor();
  assert.equal(await card.getByText('Latest available').locator('..').locator('dd').innerText(), 'Unknown');
  assert.equal(await card.getByText(/Up to date/).count(), 0);
  assert.equal(await card.getByText(/None verified/).count(), 0);
  await context.setOffline(false);
  manifest = 'next-build';
  await button('Check for updates').click();
  await card.getByText('next-build', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Update now', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('jnt2_seen_build')).changedAt), null);
  assert.deepEqual(errors, []);
  console.log('PASS malformed manifest, offline restart, incomplete cache and available build distinct from installed');
} finally {
  await browser?.close();
  await server.close();
}
