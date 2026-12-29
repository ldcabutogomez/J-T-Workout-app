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
const { profile } = await import('./helpers.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-account-'));
const fixtures = '/account-fixture';
const when = Date.parse('2026-12-28T14:00:00Z');
const date = new Date(when).toISOString();
const lifter = profile({ gender: 'female', tone: 'off', id: 'first', name: 'Jordan' });
const next = profile({ gender: 'female', tone: 'off', id: 'second', name: 'Morgan' });
const third = profile({ gender: 'female', tone: 'off', id: 'third', name: 'Casey' });
const endpoint = 'https://web.push.apple.com/synthetic';
const errors = [];
const members = [];
const removed = [];
const read = [];
const signInReply = id => ({
  access_token: 'fake.' + Buffer.from(JSON.stringify({ sub: id, email: id + '@example.test' })).toString('base64url') + '.fake',
  refresh_token: 'refresh-' + id, expires_in: 3600,
});
// Hold a real component request open across a change of lifter, account or conversation.
let held;
function hold(path) {
  held = { path, started: Promise.withResolvers(), release: Promise.withResolvers() };
  return held;
}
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
    const account = request.headers().authorization === 'Bearer fake' ? 'first' :
      ['first', 'second', 'third'].find(id => request.headers().authorization === 'Bearer ' + signInReply(id).access_token);
    if (held?.path === path) {
      const call = held;
      held = null;
      call.started.resolve();
      await call.release.promise;
    }
    if (path === 'verify') return reply(signInReply(body.email.split('@')[0]));
    if (path === 'token') return reply(signInReply(body.refresh_token.slice(8)));
    if (path === 'community_push') {
      if (method === 'DELETE') removed.push([account, url.searchParams.get('user_id')]);
      return reply(method === 'GET' && account === 'first' ? [{ endpoint }] : []);
    }
    if (path === 'community_members') {
      if (method === 'POST') {
        members.push(account);
        if (!account || account !== body.user_id || account !== body.snapshot.profileId) errors.push('Cross-profile member update');
      }
      return reply([]);
    }
    if (path === 'community_feed') return reply([{ id: 'item', user_id: 'other', display_name: account + ' feed',
      created_at: date, summary: { kind: 'workout', week: 1, day: 1, sets: 18, title: 'Squat', volumeLb: 3400 } }]);
    if (path === 'dm_conversation_list') return reply(['A', 'B'].map(id => ({
      id, other_id: 'other-' + id, other_name: account + ' chat ' + id, last_at: date,
    })));
    if (path === 'dm_message_list') return reply([{ id: 'message', sender_id: 'other', created_at: date, body: account + ' note ' + body.p_conversation }]);
    if (path === 'mark_dm_read') { read.push([account, body.p_conversation]); return reply(null); }
    if (path === 'my_activity_notifications' || path === 'pull_snapshots') return reply([]);
    if (path === 'push_snapshot') return reply(null);
    if (path === 'push-api') return reply({ ok: true });
    errors.push('Unexpected route ' + path);
    return route.abort();
  });
  await context.addInitScript(({ lifter, next, endpoint }) => {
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
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', 'yes');
    localStorage.setItem('jnt2_auth_session', JSON.stringify({ userId: 'first', accessToken: 'fake', refreshToken: 'refresh-first', expiresAt: Date.now() + 3600_000 }));
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_sync_profile', lifter.id);
    localStorage.setItem('jnt2_pair_code', 'ABCDE23456');
    localStorage.setItem('jnt2_device_id', 'first-device');
    localStorage.setItem('jnt2_last_backup_at', String(Date.now()));
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('profiles', { keyPath: 'id' });
      store.put(lifter);
      store.put(next);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, next, endpoint });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  const go = name => page.getByRole('button', { name, exact: true }).tap();
  const tab = name => page.getByRole('tab', { name }).tap();
  const login = () => page.evaluate(() => JSON.parse(localStorage.getItem('jnt2_auth_session')));
  const choose = async name => {
    await page.getByRole('heading', { name: 'Who uses this phone?' }).waitFor();
    await page.getByRole('button', { name: new RegExp(name) }).tap();
    await page.getByLabel('Signed in as ' + name).waitFor();
  };
  const changeTo = async name => {
    await go('Settings');
    await go('Switch who uses this phone');
    await choose(name);
    await go('Activity');
    await page.getByText('Join the community').waitFor();
    assert.equal(await login(), null);
  };
  const verify = async account => {
    await page.getByLabel('Email', { exact: true }).fill(account + '@example.test');
    await page.getByRole('button', { name: /already have a code/ }).tap();
    await page.getByLabel('Sign-in code').fill('123456');
    await go('Verify');
  };
  const waitForRequest = async call => {
    let timer;
    try {
      await Promise.race([call.started.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Expected request to ' + call.path)), 9000);
      })]);
    } finally { clearTimeout(timer); }
  };
  await page.goto(origin);
  await go('Activity');
  await page.getByText('first feed').waitFor();
  assert.equal((await login()).profileId, 'first');
  await page.getByRole('button', { name: 'Push on' }).waitFor();
  await tab('Messages');
  const messages = hold('dm_message_list');
  await page.getByRole('button', { name: /first chat A/ }).tap();
  await waitForRequest(messages);
  await page.getByLabel('Message', { exact: true }).fill('Draft for A');
  await go('Back to conversations');
  await page.getByRole('button', { name: /first chat B/ }).tap();
  await page.getByText('first note B').waitFor();
  messages.release.resolve();
  assert.equal(await page.getByLabel('Message', { exact: true }).inputValue(), '');
  await tab('Feed');
  assert.deepEqual(read, [['first', 'B']]);

  const feed = hold('community_feed');
  await go('Refresh activity');
  await waitForRequest(feed);
  // Leave a real pending post while handing over the phone. The fixture treats
  // any activities upload under the next login as an unexpected request.
  await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }));
  await go('Today');
  await go('Log a run');
  await page.getByPlaceholder('3.10').fill('3');
  await page.getByPlaceholder('Minutes').fill('27');
  await page.getByLabel('Post to Activity').check();
  await page.getByLabel('Wrap-up').fill('First profile recap');
  await go('Save run');
  await go('Activity');
  await page.getByRole('button', { name: 'Cancel post' }).waitFor();
  await changeTo(next.name);
  await page.evaluate(() => { delete navigator.onLine; window.dispatchEvent(new Event('online')); });
  assert.equal(await page.evaluate(() => localStorage.getItem('unsubscribed')), 'yes');
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_pair_code')), null);
  assert.deepEqual(removed, [['first', 'eq.first']]);
  await verify(next.id);
  await page.getByText('second feed').waitFor();
  feed.release.resolve();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.equal(await page.getByRole('button', { name: 'Cancel post' }).count(), 0);
  const queued = () => page.evaluate(() => Object.keys(localStorage)
    .filter(k => k.startsWith('jnt2_activity_delivery_')).map(k => localStorage.getItem(k)).join(''));
  assert.match(await queued(), /First profile recap/);
  await tab('Messages');
  await page.getByRole('button', { name: /second chat B/ }).tap();
  await page.getByText('second note B').waitFor();
  await tab('Feed');
  assert.equal(await page.getByText('first feed').count(), 0);
  assert.equal(await page.getByText('second feed').count(), 1);
  assert.equal((await login()).profileId, 'second');
  assert.ok(members.includes('first') && members.includes('second'));
  assert.deepEqual(errors, []);
  console.log('PASS account binding, conversation isolation, delayed feed and push cleanup on switch');

  const refresh = hold('token');
  await page.evaluate(() => {
    const key = 'jnt2_auth_session';
    const current = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...current, expiresAt: Date.now() }));
  });
  await page.reload();
  await waitForRequest(refresh);
  await changeTo(lifter.name);
  refresh.release.resolve();
  const code = hold('verify');
  await verify(lifter.id);
  await waitForRequest(code);
  await changeTo(next.name);
  code.release.resolve();
  await verify(next.id);
  await page.getByText('second feed').waitFor();
  assert.equal((await login()).userId, 'second');
  assert.deepEqual(errors, []);
  console.log('PASS late refresh and verification cannot resurrect a previous lifter’s session');

  await go('Settings');
  await page.locator('input[accept*="json"]').setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: when, profiles: [lifter, third],
      sessions: [], activeSessions: [], runs: [],
    })),
  });
  await choose(third.name);
  assert.equal(await queued(), '', 'replacement data must not inherit any earlier post approvals');
  await go('Activity');
  await page.getByText('Join the community').waitFor();
  assert.equal(await login(), null);
  await verify(third.id);
  await page.getByText('third feed').waitFor();
  await go('Settings');
  await go('Undo last replace-all import');
  await choose(next.name);
  await go('Activity');
  await page.getByText('Join the community').waitFor();
  assert.equal(await login(), null);
  await page.reload();
  await go('Activity');
  await page.getByText('Join the community').waitFor();
  assert.equal(await login(), null);
  assert.deepEqual(errors, []);
  console.log('PASS replacing and undoing a backup with different lifters never transfers a sign-in');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await rm(outDir, { recursive: true, force: true });
}
