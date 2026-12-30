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
const notifications = [];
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
    if (url.origin === origin && url.pathname === fixtures + '/functions/v1/push-api') {
      const body = request.postDataJSON();
      assert.equal(body.action, 'notify');
      assert.match(body.eventId, /^plan-[a-f0-9]{24}$/);
      notifications.push(body);
      return route.fulfill({ json: { ok: true, status: 'accepted' } });
    }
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
  await page.waitForFunction(() => !document.body.innerText.includes('Syncing'));
  await page.reload();
  await go('Progress');
  await control('Hide accessory suggestions', 'switch').waitFor();
  console.log('PASS estimated strength, training blocks, weekly work sets, saved accessory opt-in and exercise history');

  await go('Together');
  await page.getByText('Nice lift!', { exact: false }).waitFor();
  const card = page.getByRole('button', { name: /^Training together/ });
  const sheet = page.getByRole('dialog');
  const openPlan = async state => {
    await card.filter({ hasText: state }).tap();
    await sheet.getByRole('heading', { name: 'Training together' }).waitFor();
  };
  const checkSheet = async () => {
    await page.setViewportSize({ width: 320, height: 640 });
    assert.ok(await sheet.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= -1 && box.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
    }), 'Training options fit a narrow phone');
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await openPlan('Taylor invited you');
  await checkSheet();
  assert.equal(await control('Accept time').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_partner_plan')), null);
  assert.ok(calls.length);
  assert.ok(calls.every(snapshot => !snapshot.pair && !snapshot.weekCodes && !snapshot.workout));
  await go('Share plans and recaps');
  await waitForPush(snapshot => snapshot?.pair?.goal === 16);
  assert.equal(latest().pair.proposedAt, undefined);
  // A full local store cannot silently mark the invitation as accepted.
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key !== 'jnt2_partner_plan') return write.call(this, key, value);
      Storage.prototype.setItem = write;
      throw new DOMException('Full', 'QuotaExceededError');
    };
  });
  await go('Accept time');
  await sheet.getByText(/Could not save on this phone/).waitFor();
  assert.equal(latest().pair.proposedAt, undefined);
  await go('Accept time');
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === meeting);
  await card.filter({ hasText: 'Meeting together' }).waitFor();
  await card.getByRole('timer').filter({ hasText: 'Starts in 1d 00:00:00' }).waitFor();
  await go('Match Taylor · 4 days');
  await page.getByRole('heading', { name: 'Shared monthly goal' }).waitFor();
  await waitForPush(snapshot => snapshot?.pair?.goal === 4);
  assert.equal(await page.locator('.partner-badges [data-earned="true"]').count(), 3);
  await go('Last month');
  await page.getByRole('heading', { name: 'November recap' }).waitFor();
  await openPlan('Meeting together');
  await go('Send a cheer');
  await go('Strong work');
  await go('Share cheer');
  await waitForPush(snapshot => snapshot?.pair?.encouragement?.text === 'Strong work, Taylor!');
  assert.equal(latest().pair.proposedAt, meeting);
  await checkWidth();
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => !document.body.innerText.includes('Syncing'));
  await page.reload();
  await go('Together');
  await openPlan('Meeting together');
  await go('Send a cheer');
  await sheet.getByText(/Your latest cheer.*Strong work, Taylor!/).waitFor();
  await go('Remove cheer');
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === meeting && !snapshot.pair.encouragement);

  await openPlan('Meeting together');
  await go('Cancel meetup');
  await go('Keep workout');
  await go('Suggest another time');
  await checkSheet();
  const input = sheet.getByLabel('Workout time');
  await input.fill('2026-12-27T18:00');
  await go('Propose new time');
  await sheet.getByText(/Choose a valid future time/).waitFor();
  assert.equal(latest().pair.proposedAt, meeting);
  await go('Tomorrow 6 PM');
  assert.equal(await input.inputValue(), '2026-12-29T18:00');
  await go('Propose new time');
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === Date.parse('2026-12-29T23:00:00Z'));
  await openPlan('Two times proposed');
  await sheet.getByText(/^Taylor ·/).waitFor();
  await sheet.getByText(/^You ·/).waitFor();
  await go('Decline both times');
  await waitForPush(snapshot => snapshot?.pair?.declinedAt === meeting && !snapshot.pair.proposedAt);
  await openPlan('You declined');
  await go('Accept original time');
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === meeting && !snapshot.pair.declinedAt);
  await openPlan('Meeting together');
  await go('Cancel meetup');
  await control('Keep workout').waitFor();
  assert.equal(latest().pair.proposedAt, meeting);
  await go('Cancel meetup');
  await waitForPush(snapshot => snapshot?.pair?.canceledAt === meeting && !snapshot.pair.proposedAt);

  // Cancel closes the meetup. The earlier acceptance can never resurrect it.
  await openPlan('Meetup canceled');
  assert.equal(await control('Accept original time').count(), 0);
  delete shared.pair.proposedAt;
  await go('Sync now');
  await control('Propose a workout').waitFor();
  await go('Today 6 PM');
  await go('Propose a workout');
  await waitForPush(snapshot => snapshot?.pair?.proposedAt === Date.parse('2026-12-28T23:00:00Z'));
  await openPlan('You proposed');
  await go('Withdraw proposal');
  await waitForPush(snapshot => !!snapshot?.pair && !snapshot.pair.proposedAt && !snapshot.pair.declinedAt);
  assert.doesNotMatch(JSON.stringify(calls), /private setup|actualReps|setId|Back Squat|accessoryIdeas/);
  assert.equal(await card.getByRole('timer').count(), 0);
  for (let i = 0; i < 40 && notifications.length < 7; i++) await page.waitForTimeout(50);
  assert.deepEqual(notifications.map(n => n.kind), ['accept', 'counter', 'decline', 'accept', 'cancel', 'invite', 'cancel']);
  assert.equal(new Set(notifications.map(n => n.eventId)).size, 7);
  assert.doesNotMatch(JSON.stringify(notifications), /proposedAt|encouragement|actualReps|photo|Taylor/);
  console.log('PASS confirmed countdown and private plan alerts with no extra notifications on cheers, sync or reload');
  await control('Stop sharing plans and recaps', 'switch').tap();
  await waitForPush(snapshot => !!snapshot && !snapshot.pair);
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_partner_plan')), null);
  console.log('PASS paired calendars, goals, recaps, opt-in, meetup replies, counterproposals, cancellation, cheer, reload and privacy');

  page.once('dialog', dialog => dialog.accept());
  await go('Unlink');
  await control('Create a code').waitFor();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async text => { window.copied = text; } },
  }));
  await openPlan('Propose a workout');
  await checkSheet();
  await input.fill('2026-12-30T17:15');
  await go('Copy invitation');
  await sheet.getByText(/Copied. Paste/).waitFor();
  assert.match(await page.evaluate(() => window.copied), /Dec 30.*5:15.*America\/New_York/);
  await go('Compare calendars');
  await sheet.waitFor({ state: 'hidden' });
  const wednesday = page.getByRole('button', { name: /Plan workout on Wednesday/ });
  await wednesday.tap();
  assert.equal(await input.inputValue(), '2026-12-30T18:00');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('Denied'); }; });
  await go('Copy invitation');
  assert.match(await sheet.getByLabel('Message to copy').inputValue(), /Dec 30/);
  await go('Back to training options');
  await go('Link phones');
  await sheet.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.id === 'partner-link');
  await card.press('Enter');
  await sheet.waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.closest('.together-invite'));
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_partner_plan')), null);
  assert.deepEqual(errors, []);
  console.log('PASS unpaired invitations, clipboard fallback, calendar day shortcuts, link focus and keyboard navigation');

  const pairingState = () => page.evaluate(() => [
    localStorage.getItem('jnt2_pair_code'), localStorage.getItem('jnt2_sync_profile'),
  ]);
  const pair = page.getByLabel('Partner code', { exact: true });
  await pair.fill('bad');
  await go('Join');
  await page.getByText(/That code does not look right/).waitFor();
  assert.equal((await pairingState())[0], null);
  await pair.fill('abcde-23456');
  await go('Join');
  await control('Unlink').waitFor();
  assert.deepEqual(await pairingState(), ['ABCDE23456', lifter.id]);
  await page.reload();
  await go('Together');
  await control('Unlink').waitFor();
  assert.deepEqual(await pairingState(), ['ABCDE23456', lifter.id]);
  page.once('dialog', dialog => dialog.accept());
  await go('Unlink');
  await control('Create a code').waitFor();
  assert.equal((await pairingState())[0], null);
  await go('Create a code');
  await control('Unlink').waitFor();
  const [generated, owner] = await pairingState();
  assert.match(generated, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.equal(owner, lifter.id);
  assert.deepEqual(errors, []);
  console.log('PASS reject invalid code, normalize and join, persist link, unlink and generate a code for this profile');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
