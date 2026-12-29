// Two isolated phones talk only to a shared in-memory snapshot fixture on loopback.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';

register();
const { profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-rotation-'));
const fixtures = '/rotation-fixture';
const code = 'ABCDE23456';
const errors = [];
const snapshots = new Map();
const pushes = [];
let holdNext = false;
let stalled;
async function expectUpload(test) {
  for (let i = 0; i < 130; i++) {
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('Expected a synthetic upload before timeout');
}
const started = Date.parse('2026-12-28T14:00:00Z');
let server;
let browser;

const tap = (scope, name) => scope.getByRole('button', { name, exact: true }).tap();
const live = page => page.getByRole('region', { name: 'Partner workout' });
const turn = (page, value) => page.locator(`.train-together[data-turn="${value}"]`).waitFor();
const log = page => tap(page.locator('.log-set[data-current="true"]'), 'Log set');

async function phone(origin, id, name, width) {
  const device = 'phone-' + id;
  const lifter = profile({
    id, name, gender: 'female', currentWeek: 7, workoutView: 'focus', shareLive: true,
    hapticsEnabled: false, autoStartRest: false, tone: 'off', soundEnabled: false, appearanceMode: 'dark',
  });
  const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), started - 120000);
  draft.note = 'Private workout note';
  draft.exercises[0].userNote = 'Private setup note';
  const context = await browser.newContext({
    hasTouch: true, isMobile: true, locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce',
    viewport: { width, height: 844 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(15000);
  await context.clock.setFixedTime(new Date(started));
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && !url.pathname.startsWith(fixtures)) return route.continue();
    if (url.origin === origin && request.method() === 'POST') {
      const body = request.postDataJSON();
      if (body.p_code !== code) errors.push('Unexpected pairing');
      if (url.pathname.endsWith('/push_snapshot')) {
        const row = body.p_snapshot;
        if (body.p_device !== device || row.deviceId !== device || row.profileId !== id) errors.push('Unexpected owner');
        if (/Private|exercises|sessionId|actualReps|prescribedReps|slotId/.test(JSON.stringify(row))) errors.push('Private data in snapshot');
        pushes.push(row);
        if (holdNext && id === 'a') {
          holdNext = false;
          stalled = route;
          return;
        }
        snapshots.set(id, row);
        return route.fulfill({ json: null });
      }
      if (url.pathname.endsWith('/pull_snapshots')) return route.fulfill({ json: [...snapshots.values()] });
    }
    errors.push('Unexpected route ' + url.pathname);
    return route.abort();
  });
  await context.addInitScript(({ lifter, draft, code, device }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_sync_profile', lifter.id);
    localStorage.setItem('jnt2_pair_code', code);
    localStorage.setItem('jnt2_device_id', device);
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, draft, code, device });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await tap(page, 'Together');
  return page;
}

try {
  await build({
    envFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(fixtures),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('synthetic'),
      'import.meta.env.VITE_VAPID_PUBLIC_KEY': '""',
    },
  });
  server = await preview({ configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const [a, b] = await Promise.all([phone(origin, 'a', 'Jordan', 390), phone(origin, 'b', 'Taylor', 320)]);
  // Simulate phones twelve seconds apart. A set on A now precedes B’s join on B’s clock.
  const advance = seconds => Promise.all([a, b].map((page, i) => page.clock.setFixedTime(new Date(started + (seconds + 12 * i) * 1000))));
  for (const [page, name] of [[a, 'Taylor'], [b, 'Jordan']]) {
    const card = live(page);
    await card.getByText(name, { exact: true }).waitFor();
    await card.getByText('Live', { exact: true }).waitFor();
    await card.getByText('Back Squat', { exact: true }).waitFor();
    assert.equal(await card.getByRole('progressbar').getAttribute('value'), '0');
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await tap(page, 'Today');
  }
  assert.ok([...snapshots.values()].every(row => !row.progress.rotation));
  await tap(a, 'Join Train Together');
  await turn(a, 'waiting');
  await advance(1);
  await tap(b, 'Join Train Together');
  await Promise.all([turn(a, 'you'), turn(b, 'partner')]);
  await a.locator('.train-together').getByText('Your turn').waitFor();
  await a.locator('.coast-dock .rotation-cue').filter({ hasText: 'Your turn' }).waitFor();
  await b.locator('.train-together').getByText('Jordan’s turn').waitFor();
  assert.ok(await b.locator('.train-together').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  console.log('PASS paired live cards and opt-in on both phones');

  await tap(a, 'Pass turn');
  await Promise.all([turn(a, 'partner'), turn(b, 'you')]);
  assert.equal(snapshots.get('a').progress.done, 0);
  assert.ok(await a.locator('.train-together').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await tap(a, 'Undo pass');
  await Promise.all([turn(a, 'you'), turn(b, 'partner')]);
  assert.equal(snapshots.get('a').progress.done, 0);
  assert.equal(snapshots.get('b').progress.done, 0);
  console.log('PASS manual pass and undo leave both set logs unchanged');

  // Abort a draft write. No handoff should reach the other phone until the retry commits.
  await advance(2);
  await a.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      if (this.name === 'activeSessions') {
        IDBObjectStore.prototype.put = original;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
  await log(a);
  await a.getByRole('button', { name: 'Retry save' }).waitFor();
  await turn(a, 'you');
  await turn(b, 'partner');
  assert.equal(snapshots.get('a').progress.done, 0);
  await tap(a, 'Retry save');
  await Promise.all([turn(a, 'partner'), turn(b, 'you')]);
  assert.equal(snapshots.get('a').progress.done, 1);
  assert.equal(snapshots.get('a').progress.rotation.lastSetAt, started + 2000);
  await advance(3);
  await log(b);
  await Promise.all([turn(a, 'you'), turn(b, 'partner')]);
  assert.equal(snapshots.get('b').progress.done, 1);
  assert.equal(snapshots.get('b').progress.rotation.lastSetAt, started + 15000);
  console.log('PASS failed local write, retry and alternating committed sets');

  await advance(4);
  await tap(a, 'Pause workout');
  await a.getByRole('dialog', { name: 'Workout paused' }).waitFor();
  await turn(b, 'paused');
  await tap(b, 'Together');
  await live(b).getByText('Paused', { exact: true }).waitFor();
  assert.equal(await live(b).getByRole('progressbar').getAttribute('value'), '1');
  assert.match(await live(b).innerText(), /1 \/ \d+ sets/);
  assert.equal(snapshots.get('a').workout, undefined);
  if (process.env.JNT2_EVIDENCE) await live(b).screenshot({ path: join(process.env.JNT2_EVIDENCE, 'partner-paused.png') });
  await advance(5);
  await tap(a, 'Resume workout');
  await live(b).getByText('Live', { exact: true }).waitFor();
  await tap(b, 'Today');
  await Promise.all([turn(a, 'you'), turn(b, 'partner')]);
  if (process.env.JNT2_EVIDENCE) await b.locator('.train-together').screenshot({ path: join(process.env.JNT2_EVIDENCE, 'partner-turn.png') });
  await advance(6);
  await tap(b, 'Leave Train Together');
  await turn(a, 'waiting');
  assert.equal(snapshots.get('b').progress.rotation, undefined);
  await tap(a, 'Leave Train Together');
  assert.equal(await a.locator('.rotation-cue').count(), 0);
  for (const page of [a, b]) {
    await page.getByRole('button', { name: 'Join Train Together' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_train_together')), null);
  }
  console.log('PASS pause, partner progress, resume and independent leave');

  const stale = await a.context().newPage();
  await stale.goto(origin);
  await tap(stale, 'Together');
  await live(stale).waitFor();
  await tap(stale, 'Today');
  await stale.waitForTimeout(1800);
  await a.bringToFront();
  const online = page => page.evaluate(() => window.dispatchEvent(new Event('online')));
  holdNext = true;
  await online(a);
  await expectUpload(() => stalled);
  await advance(8);
  await log(a);
  await online(a);
  await expectUpload(() => snapshots.get('a').progress.done === 2);
  await stalled.abort().catch(() => {});
  pushes.length = 0;
  await stale.bringToFront();
  await online(stale);
  await expectUpload(() => pushes.some(row => row.profileId === 'a'));
  assert.ok(pushes.filter(row => row.profileId === 'a').every(row => row.progress.done === 2));
  console.log('PASS stalled upload retries latest committed set and stale tab cannot rewind progress');

  await a.bringToFront();
  await tap(a, 'Together');
  a.once('dialog', dialog => dialog.accept());
  await tap(a, 'Unlink');
  await a.waitForFunction(() => !localStorage.getItem('jnt2_pair_code'));
  pushes.length = 0;
  await stale.bringToFront();
  await online(stale);
  await stale.waitForTimeout(1800);
  assert.equal(pushes.filter(row => row.profileId === 'a').length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS unlink stops uploads from an already-open tab');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
