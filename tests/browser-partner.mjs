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
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-partner-'));
const fixtures = '/partner-fixture';
const when = Date.parse('2026-12-28T14:00:00Z');
const { DEFAULT_PUSH_SETTINGS } = await import('../src/sync/push.ts');
const lifter = profile({ id: 'local', name: 'Jordan', gender: 'female', tone: 'off', workoutView: 'focus' });
const draft = { ...completeSession(lifter, 1, 1, when - 1_800_000), status: 'active', completedTime: undefined };
const partner = profile({ id: 'remote', name: 'Taylor' });
const shared = snapshotFromHistory(partner, [], when, 'second-device', { activeSession: null });
const member = { user_id: 'other', display_name: partner.name, snapshot: { ...shared } };
const date = new Date(when).toISOString();
const post = { id: 'post', user_id: 'other', display_name: partner.name, created_at: date,
  summary: { kind: 'workout', week: 1, day: 1, sets: 18, title: 'Squat', volumeLb: 3400 } };
const endpoint = 'https://web.push.apple.com/synthetic';
let registered;
let activity;
let refuse = false;
const sends = [];
const posts = [];
let refusePost = false;
const uploads = [];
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
      'import.meta.env.VITE_VAPID_PUBLIC_KEY': JSON.stringify('AQID'),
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
    if (url.origin !== origin) {
      errors.push('Unexpected external request');
      return route.abort();
    }
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : {};
    const reply = json => route.fulfill({ json });
    const path = url.pathname.split('/').pop();
    if (path === 'push-api') {
      if (body.code !== 'ABCDE23456' || body.device !== 'first-device') errors.push('Wrong pairing');
      if (body.action === 'status') return reply({ ok: true, registered: registered?.endpoint === body.endpoint,
        refreshKeys: registered?.auth !== body.keys?.auth, ...registered?.settings });
      if (body.action === 'save') {
        if (refuse) return route.fulfill({ status: 503, json: { error: 'busy' } });
        registered = { endpoint: body.subscription.endpoint, auth: body.subscription.keys.auth, settings: body.settings };
        return reply({ ok: true });
      }
      if (body.action === 'delete') { registered = undefined; return reply({ ok: true }); }
      if (body.action === 'test' || body.action === 'notify') {
        sends.push(body);
        return reply({ ok: true, sent: 1, status: 'accepted' });
      }
    }
    if (path === 'activities' && method === 'POST') {
      if (url.searchParams.get('on_conflict') !== 'user_id,source_id') errors.push('Non-idempotent post');
      posts.push(body);
      if (refusePost) return route.fulfill({ status: 503, json: { error: 'try again later' } });
      return route.fulfill({ status: 201, body: '' });
    }
    if (path === 'community_push') {
      if (method === 'GET') return reply(activity ? [activity] : []);
      if (method === 'POST') activity = body;
      if (method === 'DELETE') activity = undefined;
      return reply(null);
    }
    if (path === 'push_snapshot') { uploads.push(body.p_snapshot); return reply(null); }
    if (path === 'pull_snapshots') return reply([shared]);
    if (path === 'community_members') {
      if (method === 'GET') return reply([member]);
      if (body.snapshot.avatar || JSON.stringify(body).includes('data:image')) errors.push('Public photo upload');
      return reply(null);
    }
    if (path === 'community_feed') return reply([post, { ...post, id: 'different', user_id: 'stranger' }]);
    if (path === 'activity_comment_list') return reply([{ ...post, id: 'comment', body: 'Well done!' }]);
    if (path === 'my_activity_notifications') return reply([]);
    if (path === 'dm_conversation_list') return reply([{ id: 'thread', other_id: 'other', other_name: 'Taylor', last_at: date }]);
    errors.push('Unexpected route ' + path);
    return route.abort();
  });
  const scratch = await context.newPage();
  shared.avatar = { thumb: await scratch.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#79ccdb';
    ctx.fillRect(0, 0, 48, 48);
    return canvas.toDataURL('image/jpeg');
  }) };
  await scratch.close();
  await context.addInitScript(({ lifter, draft, settings, endpoint }) => {
    if (location.protocol !== 'http:') return;
    Object.defineProperty(window, 'PushManager', { value: class {} });
    Object.defineProperty(window, 'Notification', { value: {
      permission: 'granted', requestPermission: async () => { throw new Error('Unexpected permission prompt'); },
    } });
    const sub = {
      get endpoint() { return localStorage.getItem('endpoint') || endpoint; },
      toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' } }; },
      unsubscribe: async () => { localStorage.setItem('unsubscribed', 'yes'); },
    };
    const registration = Object.assign(new EventTarget(), { update: async () => {}, pushManager: {
      getSubscription: async () => localStorage.getItem('expired') ? null : sub,
      subscribe: async () => { localStorage.removeItem('expired'); return sub; },
    } });
    Object.defineProperty(navigator, 'serviceWorker', { value: Object.assign(new EventTarget(), {
      ready: Promise.resolve(registration), getRegistration: async () => registration, register: async () => registration,
    }) });
    if (localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_auth_session', JSON.stringify({ userId: 'local-user', accessToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 3600_000 }));
    localStorage.setItem('jnt2_push_settings', JSON.stringify({ ...settings, enabled: true }));
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_sync_profile', lifter.id);
    localStorage.setItem('jnt2_pair_code', 'ABCDE23456');
    localStorage.setItem('jnt2_device_id', 'first-device');
    localStorage.setItem('jnt2_last_backup_at', String(Date.now()));
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, draft, settings: DEFAULT_PUSH_SETTINGS, endpoint });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const control = (name, role = 'button') => page.getByRole(role, { name, exact: true });
  const go = name => control(name).tap();
  const wait = async check => {
    for (let i = 0; i < 150 && !check(); i++) await page.waitForTimeout(50);
    assert.ok(check(), 'Expected synthetic server update');
  };
  await page.goto(origin);
  await go('Settings');
  const registeredText = page.getByText('This phone is registered');
  await registeredText.waitFor();
  assert.equal(registered.endpoint, endpoint);
  assert.equal(activity, undefined);
  assert.equal(sends.length, 0);
  await go('Test notification on this phone');
  await page.getByText(/Push service accepted/).waitFor();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].action, 'test');
  assert.equal(sends[0].endpoint, endpoint);
  await go('Activity');
  await go('Push off');
  await control('Push on').waitFor();
  assert.equal(activity.endpoint, endpoint);
  assert.equal(activity.user_id, 'local-user');
  await page.evaluate(() => {
    localStorage.setItem('endpoint', 'https://web.push.apple.com/refreshed');
    localStorage.setItem('expired', 'yes');
    window.dispatchEvent(new Event('online'));
  });
  await wait(() => activity?.endpoint.endsWith('refreshed') && registered?.endpoint.endsWith('refreshed'));
  registered.auth = 'outdated';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await wait(() => registered?.auth === 'synthetic');
  await go('Settings');
  await go('Turn off partner notifications');
  await control('Turn on notifications').waitFor();
  assert.equal(registered, undefined);
  assert.ok(activity);
  refuse = true;
  await go('Turn on notifications');
  await page.getByText('Notifications failed (503).').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('jnt2_push_settings')).enabled), false);
  refuse = false;
  await go('Turn on notifications');
  await registeredText.waitFor();
  await go('Activity');
  await go('Push on');
  await control('Push off').waitFor();
  assert.equal(activity, undefined);
  assert.ok(registered);
  assert.equal(await page.evaluate(() => localStorage.getItem('unsubscribed')), null);
  console.log('PASS separate Activity and pair registrations, renewal, self-test and failed settings save');

  const cards = page.locator('article').filter({ hasText: 'Taylor' });
  await cards.first().locator('img').waitFor();
  assert.equal(await cards.first().locator('img').getAttribute('src'), shared.avatar.thumb);
  assert.equal(await cards.nth(1).locator('img').count(), 0, 'same name never matches');
  await cards.first().getByRole('button', { name: 'Show comments' }).tap();
  await page.getByText('Well done!').waitFor();
  assert.deepEqual(await cards.first().locator('img').evaluateAll(images => images.map(img => img.src)), [shared.avatar.thumb, shared.avatar.thumb]);
  await control('Messages', 'tab').tap();
  await page.locator('.activity-messages img').waitFor();
  assert.equal(await page.locator('.activity-messages img').getAttribute('src'), shared.avatar.thumb);
  await go('Settings');
  const upload = page.getByLabel('Choose a profile photo');
  const photo = { name: 'private.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(shared.avatar.thumb.split(',')[1], 'base64') };
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      if (this.name === 'profiles') {
        IDBObjectStore.prototype.put = original;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
  await upload.setInputFiles(photo);
  await page.getByText('Could not save the photo. Try again.').waitFor();
  await control('Add photo').waitFor();
  await upload.setInputFiles(photo);
  await page.getByText('Photo saved on this device.').waitFor();
  await wait(() => uploads.some(row => row.avatar?.thumb));
  assert.ok(!uploads.some(row => row.avatar?.photo));
  await page.reload();
  await go('Settings');
  await control('Change photo').waitFor();
  await registeredText.waitFor();
  console.log('PASS private thumbnails in posts, comments and messages, duplicate names, failed photo write and reload');

  await go('Today');
  await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }));
  await go('Finish workout');
  const receipt = page.getByRole('region', { name: 'Workout receipt' });
  await receipt.getByText('Workout saved on this device').waitFor();
  await receipt.getByText('Pending', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Post to Activity').isChecked(), false);
  await page.getByLabel('Post to Activity').check();
  await receipt.getByText('Will post on Done').waitFor();
  await page.getByLabel('Post to Activity').uncheck();
  await go('Done');
  assert.equal(sends.length, 1);
  await page.waitForFunction(() => localStorage.getItem('jnt2_workout_alerts'));
  await page.evaluate(() => {
    delete navigator.onLine;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  await wait(() => sends.length === 2);
  await page.waitForFunction(() => !localStorage.getItem('jnt2_workout_alerts'));
  await receipt.getByText('Accepted by push service').waitFor();
  await receipt.getByText('Private', { exact: true }).waitFor();
  assert.equal(sends[1].action, 'notify');
  assert.ok(/^workout-/.test(sends[1].eventId));
  assert.doesNotMatch(JSON.stringify(sends[1]), /private|exercises|summary|sessionId/);
  await page.reload();
  await go('Settings');
  await registeredText.waitFor();
  assert.equal(sends.length, 2);
  assert.deepEqual(errors, []);
  console.log('PASS private workout, one queued alert after reconnect, no feed post or resend on reload');

  await go('Today');
  const logRun = async (share) => {
    await go('Log a run');
    await page.getByPlaceholder('3.10').fill('3.10');
    await page.getByPlaceholder('Minutes').fill('25');
    await page.getByPlaceholder('Route, weather, how it felt…').fill('PRIVATE_RUNNING_NOTES');
    assert.equal(await page.getByLabel('Post to Activity').isChecked(), false);
    if (share) {
      await page.getByLabel('Post to Activity').check();
      await page.getByLabel('Wrap-up').fill('Approved summary');
    }
    await go('Save run');
    // The button changes to “Saving…” before IndexedDB commits. Only the
    // dialog closing confirms that the run and its sharing decision are saved.
    await page.getByRole('dialog', { name: 'Log a run' }).waitFor({ state: 'hidden' });
  };
  await logRun(false);
  await page.reload();
  await go('Activity');
  const review = page.getByRole('dialog', { name: 'Review history' });
  await go('Review and share history');
  await review.getByText(/Kept private/).first().waitFor();
  assert.equal(await review.getByText(/Kept private/).count(), 2);
  assert.equal(await review.getByRole('checkbox', { checked: true }).count(), 0);
  assert.ok(await control('Share selected (0)').isDisabled());
  assert.doesNotMatch(await review.innerText(), /PRIVATE_RUNNING_NOTES/);
  assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth));
  await go('Cancel');
  assert.equal(posts.length, 0);
  await go('Review and share history');
  await review.getByRole('checkbox', { name: /sets/ }).check();
  refusePost = true;
  await go('Share selected (1)');
  await page.getByText(/Post failed/).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].length, 1);
  assert.equal(posts[0][0].source_id, 'w:' + draft.sessionId);
  assert.equal(posts[0][0].user_id, 'local-user');
  assert.doesNotMatch(JSON.stringify(posts), /PRIVATE_RUNNING_NOTES|exercises|accessToken|refreshToken/);
  await page.reload();
  await go('Activity');
  await wait(() => posts.length === 2);
  await page.getByText(/Post failed/).waitFor();
  refusePost = false;
  await go('Retry now');
  await control('Retry now').waitFor({ state: 'hidden' });
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[0], posts[1]);
  assert.deepEqual(posts[0], posts[2]);
  await go('Review and share history');
  await review.getByText(/Shared from this phone/).waitFor();
  assert.equal(await review.getByText(/Kept private/).count(), 1);
  assert.equal(await review.getByRole('checkbox', { checked: true }).count(), 0);
  await go('Cancel');
  console.log('PASS private workout and run, selective history review, failed post, durable reload and idempotent retry');

  await go('Today');
  await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }));
  await logRun(true);
  await go('Activity');
  await control('Cancel post').waitFor();
  assert.equal(posts.length, 3);
  await page.evaluate(() => {
    delete navigator.onLine;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  await control('Cancel post').waitFor({ state: 'hidden' });
  assert.equal(posts.length, 4);
  assert.equal(posts[3].length, 1);
  assert.equal(posts[3][0].kind, 'run');
  assert.equal(posts[3][0].summary.wrap, 'Approved summary');
  assert.doesNotMatch(JSON.stringify(posts), /PRIVATE_RUNNING_NOTES/);
  await go('Review and share history');
  await review.getByText('Approved summary').waitFor();
  await go('Cancel');
  await page.reload();
  await go('Activity');
  await control('Review and share history').waitFor();
  assert.equal(posts.length, 4);
  assert.equal(sends.length, 2);
  assert.deepEqual(errors, []);
  console.log('PASS offline run, double reconnect, private note exclusion and retained custom caption');

  const second = { ...completeSession(lifter, 1, 2, when - 600_000), status: 'active', completedTime: undefined };
  await page.evaluate(row => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('activeSessions', 'readwrite');
      tx.objectStore('activeSessions').put(row);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = reject;
    };
    open.onerror = reject;
  }), second);
  await page.reload();
  await go('Finish workout');
  await page.getByLabel('Post to Activity').check();
  await page.getByLabel(/Wrap-up/).fill('Only my recap');
  await receipt.getByText('Accepted by push service').waitFor();
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('jnt2_activity_delivery_')) {
        Storage.prototype.setItem = write;
        throw new DOMException('Storage full', 'QuotaExceededError');
      }
      return write.call(this, key, value);
    };
  });
  await go('Done');
  await page.getByText(/Workout saved. Could not queue/).waitFor();
  assert.equal(posts.length, 4);
  assert.equal(await page.getByLabel(/Wrap-up/).inputValue(), 'Only my recap');
  refusePost = true;
  await go('Done');
  await receipt.getByText('Failed · will retry').waitFor();
  await receipt.getByText('Workout saved on this device').waitFor();
  assert.equal(posts.length, 5);
  assert.equal(posts[4][0].summary.wrap, 'Only my recap');
  refusePost = false;
  await go('Retry Activity post');
  await receipt.getByText('Posted', { exact: true }).waitFor();
  assert.deepEqual(posts[4], posts[5]);
  assert.equal(sends.length, 3);
  await go('Dismiss receipt');
  await receipt.waitFor({ state: 'hidden' });
  await go('Activity');
  await go('Review and share history');
  await review.getByText('Only my recap').waitFor();
  assert.equal(await review.getByRole('checkbox', { checked: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS local save, storage refusal, retained caption, independent Activity failure and one-tap receipt retry');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await rm(outDir, { recursive: true, force: true });
}
