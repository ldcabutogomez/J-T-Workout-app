// An isolated production build pointed only at an intercepted loopback fixture.
// The main build stays unchanged. Never load a real pairing or workout database.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { snapshotFromHistory } = await import('../src/engine/leaderboard.ts');
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-compare-'));
const fixtures = '/training-fixture';
const when = Date.parse('2026-12-28T14:00:00Z');
const lifter = profile({
  id: 'training-local', name: 'Jordan', gender: 'female', tone: 'off', shareLive: false,
  currentWeek: 9, currentDay: 1, schedule: { anchor: '2026-11-02', days: [0, 1, 3, 4], moves: {} },
});
const partner = profile({ id: 'training-remote', name: 'Taylor', gender: 'male', training: { monthlyGoal: 4 } });
const history = Array.from({ length: 8 }, (_, index) => {
  const date = when - 86400000 * (49 - 7 * index) - 3600000;
  const session = completeSession(lifter, index + 1, 1, date);
  session.note = 'private setup';
  for (const set of session.exercises[0].sets) {
    set.load = 150;
    set.actualReps = 8;
  }
  return session;
});
const meeting = when + 86400000;
const shared = snapshotFromHistory(partner, history.map(session => ({ ...session, profileId: partner.id })),
  when, 'second-device', { pair: { proposedAt: meeting, encouragement: { text: 'Nice lift!', at: when } } });
const calls = [];
const errors = [];
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
let server;
let browser;
try {
  // Use build-time definitions, not the environment or any saved credentials.
  await build({
    envFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(fixtures),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('synthetic'),
      'import.meta.env.VITE_VAPID_PUBLIC_KEY': JSON.stringify(''),
    },
  });
  server = await preview({ configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/New_York',
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(9000);
  await context.clock.setFixedTime(new Date(when));
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && !url.pathname.startsWith(fixtures)) return route.continue();
    if (url.origin !== origin || !/^\/training-fixture\/rest\/v1\/rpc\/(push_snapshot|pull_snapshots)$/.test(url.pathname)) {
      errors.push('Unexpected external traffic');
      return route.abort();
    }
    const push = url.pathname.endsWith('push_snapshot');
    if (push) calls.push(request.postDataJSON().p_snapshot);
    return route.fulfill({ json: push ? null : [shared] });
  });
  await context.addInitScript(({ lifter, history }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_sync_profile', lifter.id);
    localStorage.setItem('jnt2_pair_code', 'ABCDE23456');
    localStorage.setItem('jnt2_device_id', 'first-device');
    localStorage.setItem('jnt2_last_backup_at', String(Date.now()));
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      const sessions = open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      history.forEach(row => sessions.put(row));
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, history });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const control = (name, role = 'button') => page.getByRole(role, { name, exact: true });
  const go = name => control(name).tap();
  const latest = () => calls.at(-1);
  async function waitForPush(check) {
    for (let i = 0; i < 150 && !check(latest()); i++) await page.waitForTimeout(50);
    assert.ok(check(latest()), 'Expected a new synthetic partner payload');
  }
  const checkWidth = async () => {
    for (const [width, height] of [[320, 640], [390, 844], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await page.goto(origin);
  await go('Progress');
  await page.getByLabel('Exercise', { exact: true }).selectOption('back-squat');
  await page.getByText('Possible plateau.', { exact: true }).waitFor();
  await page.getByText(/Compare training blocks/).tap();
  await page.getByText(/Cycle 1 · Block 2/).waitFor();
  await page.getByText(/Cycle 1 · Block 1/).waitFor();
  await page.getByRole('heading', { name: 'Weekly work sets' }).waitFor();
  await control('Show accessory suggestions', 'switch').tap();
  await page.locator('.accessory-idea').first().waitFor();
  await page.locator('#progress-history button[aria-expanded]').first().tap();
  await page.locator('#progress-history .history-trigger').first().tap();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await checkWidth();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await go('Progress');
  await control('Hide accessory suggestions', 'switch').waitFor();
  console.log('PASS estimated strength, training blocks, weekly work sets, saved accessory opt-in and exercise history');

  await go('Together');
  await page.getByText('Nice lift!', { exact: false }).waitFor();
  assert.ok(calls.length);
  assert.ok(calls.every(snapshot => !snapshot.pair && !snapshot.weekCodes && !snapshot.workout));
  await control('Share plans and recaps', 'switch').tap();
  await waitForPush(snapshot => snapshot?.pair?.goal === 16);
  await go('Match Taylor · 4 days');
  await page.getByRole('heading', { name: 'Shared monthly goal' }).waitFor();
  await waitForPush(snapshot => snapshot?.pair?.goal === 4);
  assert.equal(await page.locator('.partner-badges [data-earned="true"]').count(), 3);
  await go('Last month');
  await page.getByRole('heading', { name: 'November recap' }).waitFor();
  await page.getByText(/Plan a workout/).tap();
  await page.getByRole('button', { name: /Accept Taylor/ }).tap();
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === meeting);
  await page.getByText(/Meeting together/).waitFor();
  await go('Strong work');
  await go('Share cheer');
  await waitForPush(snapshot => snapshot?.pair?.encouragement?.text === 'Strong work, Taylor!');
  assert.doesNotMatch(JSON.stringify(calls), /private setup|actualReps|setId|Back Squat|accessoryIdeas/);
  await checkWidth();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await go('Together');
  await page.getByText(/Plan a workout/).tap();
  await page.getByText(/Your latest cheer/).waitFor();
  await control('Stop sharing plans and recaps', 'switch').tap();
  await waitForPush(snapshot => !!snapshot && !snapshot.pair);
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_partner_plan')), null);
  assert.deepEqual(errors, []);
  console.log('PASS paired calendars, goals, badges, recaps, meetup, cheer, privacy and revocation using intercepted loopback RPC');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
