// Two separate storage containers, two production builds and a real waiting service worker.
// Only the mobile shell and OS share sheet are simulated. No accounts or external services.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { build } from 'vite';
import { dbName, readRecords } from './recordSnapshot.mjs';

register();
const { completeSession, profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const first = resolve('dist');
const second = await mkdtemp(join(tmpdir(), 'jnt2-update-'));
const mount = '/workout/';
const mime = {
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
let root = first;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const name = path.slice(mount.length) || 'index.html';
  if (!path.startsWith(mount) || !/^[\w./-]+$/.test(name) || name.includes('..')) return res.writeHead(404).end();
  try {
    const data = await readFile(join(root, name));
    res.writeHead(200, { 'Content-Type': mime[extname(name)] ?? 'text/plain', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404).end(); }
});

const readVersion = async base => JSON.parse(await readFile(join(base, 'version.json'), 'utf8')).build;
const errors = [];
const now = Date.parse('2026-12-28T14:00:00Z');
const button = (page, name) => page.getByRole('button', { name, exact: true });
let browser;
try {
  await build({
    envFile: false, logLevel: 'error', build: { outDir: second, emptyOutDir: false },
    define: Object.fromEntries(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_VAPID_PUBLIC_KEY']
      .map(key => ['import.meta.env.' + key, '""'])),
  });
  const previous = await readVersion(first);
  const next = await readVersion(second);
  assert.notEqual(previous, next);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + mount;
  browser = await chromium.launch({ args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  async function openPhone() {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce' });
    context.setDefaultTimeout(15000);
    await context.clock.setFixedTime(new Date(now));
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    return page;
  }

  const schedule = { anchor: '2026-12-28', days: [0, 1, 3, 4], moves: {} };
  const a = profile({ id: 'first', name: 'Taylor', gender: 'female', currentDay: 2, schedule });
  const b = profile({ id: 'second', name: 'Cameron', gender: 'male', schedule });
  const draft = createWorkoutSession(b, getDayPrescription(1, 1, b), now - 600000);
  draft.note = 'Second lifter draft';
  const tab = await openPhone();
  await tab.goto(url + 'version.json');
  await tab.evaluate(({ dbName, profiles, history, draft }) => new Promise((resolve, reject) => {
    localStorage.setItem('jnt2_locked_profile', 'second');
    const req = indexedDB.open(dbName, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      const owners = db.createObjectStore('profiles', { keyPath: 'id' });
      for (const profile of profiles) owners.put(profile);
      db.createObjectStore('sessions', { keyPath: 'sessionId' }).put(history);
      db.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      db.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      db.createObjectStore('runs', { keyPath: 'runId' });
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error);
  }), { dbName, profiles: [a, b], history: completeSession(a, 1, 1, now - 3600000), draft });
  await tab.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true });
    Object.defineProperty(navigator, 'share', { value: async () => {
      window.attempts = (window.attempts ?? 0) + 1;
      throw new DOMException('Synthetic share', window.attempts === 1 ? 'AbortError' : 'NotAllowedError');
    } });
  });
  await tab.goto(url);
  const transfer = button(tab, 'Export browser backup');
  await transfer.waitFor();
  const before = await readRecords(tab);
  const downloads = [];
  tab.on('download', file => downloads.push(file));
  await transfer.tap();
  await tab.waitForFunction(() => window.attempts === 1);
  await transfer.waitFor();
  assert.equal(await tab.evaluate(() => localStorage.getItem('jnt2_last_backup_at')), null);
  const [download] = await Promise.all([tab.waitForEvent('download'), transfer.tap()]);
  assert.equal(downloads.length, 1);
  const data = await readFile(await download.path());
  const backup = JSON.parse(data.toString());
  assert.equal(backup.profiles.length, 2);
  assert.equal(backup.sessions.length, 1);
  assert.equal(backup.activeSessions[0].note, draft.note);
  assert.equal(await tab.evaluate(() => localStorage.getItem('jnt2_last_backup_at')), String(now));
  assert.deepEqual(await readRecords(tab), before);
  await tab.context().close();

  const page = await openPhone();
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.goto(url);
  await button(page, 'Import existing backup').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.locator('input[accept*="json"]').setInputFiles({ name: 'transfer.json', mimeType: 'application/json', buffer: data });
  await page.getByRole('heading', { name: 'Who uses this phone?' }).waitFor();
  await page.getByRole('button', { name: /Taylor/ }).tap();
  await button(page, 'Start workout').waitFor();
  const restored = await readRecords(page);
  assert.equal(restored.sessions[0].sessionId, backup.sessions[0].sessionId);
  assert.equal(restored.activeSessions[0].profileId, b.id);
  assert.equal(restored.activeSessions[0].note, draft.note);
  console.log('PASS share cancellation, denied share download, separate Home Screen import and explicit owner selection');

  const tap = name => button(page, name).tap();
  await tap('Start workout');
  await page.locator('.workout-controls').waitFor();
  const liveRows = await readRecords(page);
  assert.equal(liveRows.activeSessions.length, 2);
  await tap('Workbook mapping and engine checks');
  const checks = page.locator('section').filter({ hasText: '48 week/day prescriptions' });
  await checks.getByText('Metric rounding').waitFor();
  assert.equal(await checks.locator('svg.text-ok').count(), 6);
  assert.equal(await checks.locator('svg.text-bad').count(), 0);
  assert.deepEqual(await readRecords(page), liveRows);
  console.log('PASS all six workbook diagnostics are isolated from both lifters’ records and drafts');
  await tap('Settings');
  const status = page.getByRole('region', { name: 'System status' });
  const installed = status.getByText('Installed build', { exact: true }).locator('..').locator('dd');
  await status.getByText('All app files cached').waitFor();
  assert.equal(await installed.innerText(), previous);
  const active = await readRecords(page);
  assert.equal(active.activeSessions.length, 2);
  const oldCache = await page.evaluate(async () => {
    const names = await caches.keys();
    const other = await caches.open('unrelated-app');
    await other.put('./sentinel', new Response('keep'));
    return names.find(name => name.startsWith('jnt2-app-'));
  });
  assert.ok(oldCache);
  root = second;
  await tap('Check for updates');
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting);
  const blocked = button(page, 'Finish your workout to update');
  await blocked.waitFor();
  assert.equal(await blocked.isDisabled(), true);
  assert.equal(await installed.innerText(), previous);
  assert.deepEqual(await readRecords(page), active);
  console.log('PASS a downloaded worker stays waiting during a workout and both drafts remain intact');

  await tap('Today');
  page.once('dialog', dialog => dialog.accept());
  await tap('Discard draft');
  await button(page, 'Start workout').waitFor();
  await tap('Settings');
  assert.deepEqual(await readRecords(page), restored);
  await Promise.all([page.waitForEvent('load'), tap('Update now')]);
  await button(page, 'Start workout').waitFor();
  await tap('Settings');
  await status.getByText('All app files cached').waitFor();
  await status.getByText(/Up to date/).waitFor();
  assert.equal(await installed.innerText(), next);
  assert.deepEqual(await readRecords(page), restored);
  assert.equal(await page.evaluate(key => caches.has(key), oldCache), false);
  assert.equal(await page.evaluate(async () => (await (await caches.open('unrelated-app')).match('./sentinel'))?.text()), 'keep');
  await page.context().setOffline(true);
  await page.reload();
  await button(page, 'Start workout').waitFor();
  await tap('Settings');
  await status.getByText('All app files cached').waitFor();
  assert.equal(await installed.innerText(), next);
  assert.deepEqual(await readRecords(page), restored);
  assert.deepEqual(errors, []);
  console.log('PASS activate, reload offline, retire only the old app shell and preserve both lifters’ records');
} finally {
  await browser?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(second, { recursive: true, force: true });
}
