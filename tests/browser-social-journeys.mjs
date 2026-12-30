// Synthetic push delivery, Activity and messaging. Run the built worker event handlers
// against a fake platform, then feed their actual navigation output into the app.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';
import { readRecords } from './recordSnapshot.mjs';

register();
const { profile, completeSession } = await import('./helpers.ts');
const lifter = profile({ id: 'local', cycleId: 'c2', name: 'Casey', gender: 'female', tone: 'off', hapticsEnabled: false, soundEnabled: false });
const priorWorkout = { ...completeSession({ ...lifter, cycleId: 'c1' }, 1, 1, Date.now() - 86400000), sessionId: 'qa-shared' };
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-social-'));
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const fixtures = '/social-fixture';
const date = new Date(Date.now() - 60000).toISOString();
const account = 'app-user';
const errors = [];
let server;
let browser;

function notificationFixture(script, scope) {
  const events = {};
  let notice;
  let windows;
  let opened;
  const self = {
    addEventListener(type, listener) { events[type] = listener; },
    registration: {
      scope,
      async showNotification(title, options) { notice = { title, ...options }; },
    },
    clients: {
      async matchAll() { return windows; },
      async openWindow(url) { opened = url; },
    },
  };
  runInNewContext(script, { self, URL });
  async function dispatch(name, event) {
    let done;
    events[name]({ ...event, waitUntil(promise) { done = promise; } });
    assert.ok(done, name + ' must keep the worker alive');
    await done;
  }
  return async (url, page) => {
    let focused = false;
    let closed = false;
    let message;
    notice = opened = undefined;
    windows = page ? [{ postMessage(value) { message = value; }, async focus() { focused = true; } }] : [];
    const payload = { title: 'Training', body: 'Tap to open', tag: 'synthetic', url };
    await dispatch('push', { data: { json: () => payload } });
    assert.equal(notice.title, payload.title);
    assert.equal(notice.body, payload.body);
    assert.equal(notice.tag, payload.tag);
    await dispatch('notificationclick', { notification: { ...notice, close() { closed = true; } } });
    assert.ok(closed);
    const target = new URL(url, scope).href;
    if (!page) {
      assert.equal(opened, target);
      return opened;
    }
    assert.equal(opened, undefined);
    assert.ok(focused);
    assert.equal(message.type, 'open-url');
    assert.equal(message.url, target);
    await page.evaluate(async data => {
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, message);
  };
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
  const notify = notificationFixture(await readFile(join(outDir, 'sw.js'), 'utf8'), origin + '/');
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/New_York',
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(9000);
  const post = {
    id: 'other', user_id: 'partner', display_name: 'Taylor', created_at: date,
    summary: { kind: 'workout', week: 1, day: 1, sets: 18, title: 'Squat', volumeLb: 3400 },
  };
  const own = { ...post, id: 'mine', user_id: account, display_name: lifter.name };
  const comments = [{ id: 'received', user_id: 'partner', display_name: 'Taylor', body: 'Well done', created_at: date }];
  const messages = [{ id: 'm1', sender_id: 'partner', body: 'Meet at six?', created_at: date }];
  const requests = [];
  let holdMessages = false;
  let messagesReady = Promise.withResolvers();
  let deleted = false;
  let failComment = true;
  let failMessage = true;
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { errors.push('Unexpected external request'); return route.abort(); }
    if (!url.pathname.startsWith(fixtures)) return route.continue();
    const path = url.pathname.split('/').pop();
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : {};
    const reply = json => route.fulfill({ json });
    requests.push({ path, method, body, query: Object.fromEntries(url.searchParams) });
    if (path === 'community_members') return reply(method === 'GET' ? [] : null);
    if (path === 'community_feed') return reply(deleted ? [post] : [post, own]);
    if (path === 'activities' && method === 'DELETE') {
      deleted = true;
      return reply([{ source_id: 'w:' + priorWorkout.sessionId }]);
    }
    if (path === 'my_activity_notifications') return reply([{
      kind: 'comment', activity_id: 'mine', actor_id: 'partner', actor_name: 'Taylor',
      body: 'Well done', title: 'Squat', created_at: date,
    }]);
    if (path === 'activity_comment_list') return reply(body.p_activity === 'mine' ? comments : []);
    if (path === 'activity_likes') return reply(null);
    if (path === 'activity_comments') {
      if (method === 'DELETE') { comments.pop(); return reply(null); }
      if (failComment) { failComment = false; return route.fulfill({ status: 503, body: 'busy' }); }
      comments.push({ ...body, id: 'sent', display_name: lifter.name, created_at: date });
      return reply([comments.at(-1)]);
    }
    if (path === 'dm_conversation_list') return reply([{ id: 'chat', other_id: 'partner', other_name: 'Taylor', last_at: date }]);
    if (path === 'start_dm') return reply('chat');
    if (path === 'dm_message_list') {
      if (holdMessages) await messagesReady.promise;
      return reply(messages);
    }
    if (path === 'send_dm') {
      if (failMessage) { failMessage = false; return route.fulfill({ status: 503, body: 'busy' }); }
      messages.push({ id: 'm2', sender_id: account, body: body.p_body, created_at: date });
      return reply(null);
    }
    if (['mark_dm_read', 'block_community_user', 'report_dm'].includes(path)) return reply(null);
    errors.push(path);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/version.json');
  await page.evaluate(async ({ lifter, account, priorWorkout }) => {
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_last_backup_at', String(Date.now()));
    localStorage.setItem('jnt2_auth_session', JSON.stringify({
      userId: account, profileId: lifter.id, accessToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 3600000,
    }));
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('JackedAndTan2_LocalDB', 3);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
        db.createObjectStore('activeSessions', { keyPath: 'profileId' });
        db.createObjectStore('sessions', { keyPath: 'sessionId' }).put(priorWorkout);
        db.createObjectStore('demoSessions', { keyPath: 'sessionId' });
        db.createObjectStore('runs', { keyPath: 'runId' });
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { req.result.close(); resolve(); };
    });
  }, { lifter, account, priorWorkout });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const calls = path => requests.filter(item => item.path === path);
  const mine = page.locator('#post-mine');
  const other = page.locator('#post-other');
  const target = './?open=activity&post=mine';
  await page.goto(await notify(target));
  await mine.getByText('Well done', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await button('Show comments', other).getAttribute('aria-expanded'), 'false');
  await page.locator('.notifications-panel').getByRole('button', { name: /1 new/ }).tap();
  await page.locator('.notifications-panel').getByText('Notifications', { exact: true }).waitFor();
  await button('Hide comments', mine).tap();
  await page.getByRole('button', { name: /Taylor commented on/ }).tap();
  await button('Hide comments', mine).waitFor();
  await page.reload();
  await button('Activity').tap();
  await button('Show comments', mine).waitFor();
  assert.equal(await page.locator('.notifications-panel').getByText('Notifications', { exact: true }).count(), 1);
  await button('Mine').tap();
  await notify('./?open=activity&post=other', page);
  await button('Hide comments', other).waitFor();
  assert.equal(await button('Everyone').getAttribute('aria-pressed'), 'true');
  await notify('./?open=activity&post=deleted', page);
  await page.getByText(/That post is not in the latest posts/).waitFor();
  console.log('PASS generated push handler, cold open, seen state, warm filter reset and deleted post');
  const tapAndObserve = (control, endpoint, method) => Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/' + endpoint)
      && response.request().method() === method),
    control.tap(),
  ]);
  await tapAndObserve(button('Like this activity', other), 'activity_likes', 'POST');
  await tapAndObserve(button('Remove like', other), 'activity_likes', 'DELETE');
  assert.equal(await button('Like this activity', other).getAttribute('aria-pressed'), 'false');
  assert.deepEqual(calls('activity_likes')[0].body, { activity_id: 'other', user_id: account });
  assert.deepEqual(calls('activity_likes')[1].query, { activity_id: 'eq.other', user_id: 'eq.' + account });
  await button('Show comments', mine).tap();
  await mine.getByText('Well done', { exact: true }).waitFor();
  const comment = mine.getByLabel('Add a comment');
  await comment.fill('  Thank you  ');
  await button('Post comment', mine).tap();
  await mine.getByRole('alert').filter({ hasText: '503' }).waitFor();
  assert.equal(await comment.inputValue(), '  Thank you  ');
  assert.equal(await button('Delete your comment', mine).count(), 0);
  await button('Post comment', mine).tap();
  await mine.getByText('Thank you', { exact: true }).waitFor();
  assert.equal(await comment.inputValue(), '');
  assert.deepEqual(calls('activity_comments').map(row => row.body), Array(2).fill({
    activity_id: 'mine', user_id: account, body: 'Thank you',
  }));
  await tapAndObserve(button('Delete your comment', mine), 'activity_comments', 'DELETE');
  assert.deepEqual(calls('activity_comments')[2].query, { id: 'eq.sent', user_id: 'eq.' + account });
  assert.equal(await mine.getByText('Thank you', { exact: true }).count(), 0);
  assert.equal(await mine.getByText('Well done', { exact: true }).count(), 1);
  console.log('PASS scoped like and unlike, rejected comment retains text, retry and owner-only deletion');

  await page.getByRole('tab', { name: 'Messages' }).tap();
  await page.getByLabel('New message').selectOption('partner');
  await page.getByText('Meet at six?', { exact: true }).waitFor();
  assert.deepEqual(calls('start_dm').map(row => row.body), [{ p_other: 'partner' }]);
  page.once('dialog', dialog => dialog.accept('Synthetic report'));
  await button('Report conversation').tap();
  await page.getByRole('alert').filter({ hasText: 'Report submitted.' }).waitFor();
  assert.deepEqual(calls('report_dm').map(row => row.body), [{ p_message: 'm1', p_reason: 'Synthetic report' }]);
  const dm = page.getByLabel('Message', { exact: true });
  await dm.fill('  Six works  ');
  await button('Send message').tap();
  await page.getByRole('alert').filter({ hasText: '503' }).waitFor();
  assert.equal(await dm.inputValue(), '  Six works  ');
  await button('Send message').tap();
  await page.locator('.activity-messages p').filter({ hasText: /^Six works$/ }).waitFor();
  assert.equal(await dm.inputValue(), '');
  assert.deepEqual(calls('send_dm').map(row => row.body), Array(2).fill({ p_conversation: 'chat', p_body: 'Six works' }));
  assert.deepEqual(calls('mark_dm_read')[0].body, { p_conversation: 'chat' });
  await button('Back to conversations').tap();
  console.log('PASS start, mark read, report, rejected message and retry');

  // Hold the new thread load across a notification. An unseen response must
  // never be marked read and an interrupted draft must never be submitted.
  holdMessages = true;
  const messageList = request => request.url().endsWith('/dm_message_list');
  const pending = page.waitForRequest(messageList);
  await page.getByRole('button', { name: /Taylor/ }).tap();
  await pending;
  await dm.fill('Unsent reply');
  const reads = calls('mark_dm_read').length;
  await notify(target, page);
  const feed = page.getByRole('tab', { name: 'Feed' });
  assert.equal(await feed.getAttribute('aria-selected'), 'true');
  await mine.getByText('Well done', { exact: true }).waitFor();
  const response = page.waitForResponse(messageList);
  holdMessages = false;
  messagesReady.resolve();
  await (await response).finished();
  await button('Hide comments', mine).tap();
  await notify(target, page);
  await button('Hide comments', mine).waitFor();
  assert.equal(calls('mark_dm_read').length, reads);
  await feed.tap();

  // Simulate a phone backgrounding the app before the reopened thread loads.
  holdMessages = true;
  messagesReady = Promise.withResolvers();
  const reloading = page.waitForRequest(messageList);
  await page.getByRole('tab', { name: 'Messages' }).tap();
  assert.equal(await dm.inputValue(), 'Unsent reply');
  await reloading;
  assert.equal(calls('send_dm').length, 2);
  console.log('PASS Activity opens Feed, repeated push and Feed tap preserve the unsent reply without a hidden read');
  const visibility = state => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    Object.defineProperty(document, 'hidden', { value: state !== 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await visibility('hidden');
  const backgroundResponse = page.waitForResponse(messageList);
  holdMessages = false;
  messagesReady.resolve();
  await (await backgroundResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(calls('mark_dm_read').length, reads);
  const acknowledged = page.waitForResponse(response => response.url().endsWith('/mark_dm_read'));
  await visibility('visible');
  await acknowledged;
  await page.locator('.activity-messages p').filter({ hasText: /^Six works$/ }).waitFor();
  assert.equal(calls('mark_dm_read').length, reads + 1);
  assert.equal(await dm.inputValue(), 'Unsent reply');
  console.log('PASS delayed response while backgrounded stays unread until the conversation is visible again');
  await dm.fill('');
  page.once('dialog', dialog => dialog.dismiss());
  await button('Block Taylor').tap();
  assert.equal(calls('block_community_user').length, 0);
  page.once('dialog', dialog => dialog.accept());
  await button('Block Taylor').tap();
  await page.getByLabel('New message').waitFor();
  assert.deepEqual(calls('block_community_user').map(row => row.body), [{ p_user: 'partner' }]);
  assert.equal(calls('activities').length, 0);
  console.log('PASS dismissed and confirmed block, scoped to conversation partner');

  await notify(target, page);
  await mine.getByText('Well done', { exact: true }).waitFor();

  const beforeDelete = await readRecords(page);
  assert.equal(beforeDelete.sessions[0].sessionId, priorWorkout.sessionId);
  const remove = button('Delete your post', mine);
  assert.equal(await button('Delete your post', other).count(), 0);
  page.once('dialog', dialog => dialog.dismiss());
  await remove.tap();
  await remove.waitFor();
  assert.equal(calls('activities').length, 0);
  page.once('dialog', dialog => dialog.accept());
  await tapAndObserve(remove, 'activities', 'DELETE');
  assert.deepEqual(calls('activities')[0].query, { id: 'eq.mine', user_id: 'eq.' + account, select: 'source_id' });
  await mine.waitFor({ state: 'detached' });
  await other.waitFor();
  await page.waitForFunction(source => Object.keys(localStorage).some(key =>
    key.startsWith('jnt2_activity_delivery_') && JSON.parse(localStorage.getItem(key))?.[source]?.state === 'private'
  ), 'w:' + priorWorkout.sessionId);
  assert.deepEqual(await readRecords(page), beforeDelete);
  console.log('PASS cancel and confirm owner-only post deletion, return workout to private and retain all local records');

  await notify('./?open=together', page);
  await page.locator('nav [aria-current="page"]').filter({ hasText: 'Together' }).waitFor();
  await page.goto(await notify('./?open=together'));
  await page.locator('nav [aria-current="page"]').filter({ hasText: 'Together' }).waitFor();
  assert.equal(new URL(page.url()).search, '');
  console.log('PASS warm and cold Together pushes, navigation query consumed');
  await button('Today').tap();
  await button('Start workout').tap();
  await page.getByText('Workout in progress').waitFor();
  const first = page.locator('.log-set[data-current=true]').first().locator('input[type=number]').first();
  await first.fill('123');
  for (const url of [target, './?open=together']) {
    await notify(url, page);
    assert.equal(await button('Today').getAttribute('aria-current'), 'page');
    assert.equal(await first.inputValue(), '123');
  }
  assert.equal(calls('activities').length, 1);
  console.log('PASS open workout and pending input protected from Activity and Together notifications');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
