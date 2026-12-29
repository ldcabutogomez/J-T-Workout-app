// Synthetic two-device timeline. All cloud requests are intercepted on loopback.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { snapshotFromHistory } = await import('../src/engine/leaderboard.ts');
const { readEntry } = await import('../supabase/functions/partner-timeline/entry.ts');
const outDir = await mkdtemp(process.cwd() + '/.timeline-test-');
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const when = Date.parse('2026-12-28T14:00:00Z');
const me = profile({ id: 'mine', name: 'Jordan', gender: 'female', currentDay: 2, unit: 'kg' });
const partner = profile({ id: 'partner', name: 'Taylor' });
const mine = 'first-device';
const other = 'other-device';
const shared = snapshotFromHistory(partner, [], when, other);
const workout = { ...completeSession(me, 1, 1, when - 3_600_000), note: 'Private session note', timer: { accumulatedMs: 2_700_000, runningSince: null } };
const sessions = [
  workout,
  { ...completeSession(me, 1, 2, when - 5000), isDemo: true },
  { ...completeSession(me, 1, 3, when - 10000), isPartial: true, status: 'partial' },
  completeSession(partner, 1, 4, when - 15000),
];
const recap = { title: 'Press', sets: 20, volumeLb: 1000, minutes: 50, prs: 1, performedAt: when };
const previous = Array.from({ length: 7 }, (_, i) => ({
  id: crypto.randomUUID(), createdAt: new Date(when - (i + 1) * 60_000).toISOString(), device: other, mine: false,
  caption: 'Previous ' + i, recap,
}));
const posts = [...previous];
const calls = [];
const errors = [];
const uploads = [];
let browser;
let server;
let loseResponse = true;
const fixture = '/timeline-fixture';
try {
  await build({
    envFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(fixture),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_fixture'),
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
    viewport: { width: 320, height: 740 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(10000);
  await context.clock.setFixedTime(new Date(when));
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin && !url.pathname.startsWith(fixture)) return route.continue();
    if (url.origin !== origin) { errors.push('External traffic'); return route.abort(); }
    const path = url.pathname.split('/').pop();
    const body = req.postDataJSON();
    const reply = json => route.fulfill({ json });
    if (path === 'pull_snapshots') return reply([shared]);
    if (path === 'push_snapshot') { uploads.push(body.p_snapshot); return reply(null); }
    if (path !== 'partner-timeline') { errors.push(path); return route.abort(); }
    calls.push(body);
    const { action, code, device, ownerKey, id, before } = body;
    if (req.headers().apikey !== 'sb_publishable_fixture' || req.method() !== 'POST' || req.headers().authorization
      || code !== 'ABCDE23456' || device !== mine || !/^[a-f0-9]{32}$/.test(ownerKey) || ownerKey !== calls[0].ownerKey) errors.push('Wrong credentials');
    if (action === 'list') {
      const visible = posts.filter(row => !before || row.createdAt < before);
      return reply({ ok: true, items: [
        { ...previous[0], caption: 'Broken photo', photo: 'https://example.invalid/image.jpg' },
        ...visible.slice(0, 6),
      ], more: visible.length > 6 });
    }
    if (action === 'share') {
      const value = readEntry(body);
      if (!value || !id) return route.fulfill({ status: 400, json: { error: 'Invalid entry' } });
      if (!posts.some(post => post.id === id)) posts.unshift({ ...value, id, device, createdAt: new Date(when).toISOString(), mine: true });
      if (loseResponse) {
        loseResponse = false;
        return route.fulfill({ status: 503, json: { error: 'Synthetic dropped response' } });
      }
      return reply({ ok: true });
    }
    if (action === 'delete') {
      const index = posts.findIndex(row => row.id === id && row.mine);
      if (index === -1) errors.push('Deleting partner content');
      else posts.splice(index, 1);
      return reply({ ok: true });
    }
    errors.push('Unexpected action');
    return route.abort();
  });
  await context.addInitScript(({ me, sessions, mine }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', me.id);
    localStorage.setItem('jnt2_sync_profile', me.id);
    localStorage.setItem('jnt2_device_id', mine);
    localStorage.setItem('jnt2_pair_code', 'ABCDE23456');
    localStorage.setItem('jnt2_last_backup_at', String(Date.now()));
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(me);
      const store = open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      for (const session of sessions) store.put(session);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { me, sessions, mine });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const timeline = page.getByRole('region', { name: 'Private timeline' });
  const click = name => timeline.getByRole('button', { name, exact: true }).click();
  const together = () => page.getByRole('button', { name: 'Together', exact: true }).click();
  await page.goto(origin);
  await together();
  await timeline.getByText(/Anyone with your secret pairing code/).waitFor();
  assert.equal(calls.length, 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('jnt2_timeline_owner')), null);
  await click('Open timeline');
  await timeline.getByText('Previous 0').waitFor();
  assert.equal(await timeline.getByText('Broken photo').count(), 0);
  assert.equal(await timeline.getByRole('button', { name: 'Remove' }).count(), 0);
  assert.equal(await timeline.locator('article').count(), 6);
  await click('Older posts');
  await timeline.getByText('Previous 6').waitFor();
  assert.equal(calls.at(-1).before, previous[5].createdAt);
  await click('Refresh');
  await timeline.getByRole('button', { name: 'Older posts' }).waitFor();
  assert.equal(await timeline.locator('article').count(), 6);
  console.log('PASS opt-in load, malformed entry rejection, partner read only, pagination and refresh');
  assert.equal(await timeline.locator('option').count(), 2);
  await timeline.getByLabel('Workout recap').selectOption({ index: 1 });
  await timeline.locator('fieldset').getByText('45 min').waitFor();
  const picker = timeline.getByLabel('Timeline photo');
  await picker.setInputFiles({ name: 'invalid.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') });
  await timeline.getByText(/Could not read this photo/).waitFor();
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1840;
    canvas.height = 920;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0f0';
    ctx.fillRect(0, 0, 1840, 920);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await picker.setInputFiles({ name: 'unshared.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  const image = timeline.getByAltText('Private photo preview');
  await image.waitFor();
  assert.deepEqual(await image.evaluate(async el => { await el.decode(); return [el.naturalWidth, el.naturalHeight]; }), [960, 480]);
  const data = await image.getAttribute('src');
  assert.ok(data.startsWith('data:image/jpeg;base64,') && data.length <= 220000);
  await timeline.getByLabel('Caption (optional)').fill('Our private session');
  assert.equal(calls.some(row => row.action === 'share'), false);
  await click('Share privately');
  await timeline.getByText(/Could not confirm sharing/).waitFor();
  assert.ok(await image.isVisible(), 'Retain the preview for retry');
  await click('Share privately');
  await timeline.getByText('Shared with Taylor.').waitFor();
  const shares = calls.filter(row => row.action === 'share');
  assert.equal(shares.length, 2);
  assert.equal(shares[0].id, shares[1].id);
  assert.equal(posts.length, previous.length + 1);
  assert.equal(shares[0].photo, data);
  assert.equal(shares[0].recap.minutes, 45);
  assert.ok(shares[0].recap.sets > 1 && shares[0].recap.volumeLb > 0);
  assert.deepEqual(Object.keys(shares[0].recap).sort(), ['minutes', 'performedAt', 'prs', 'sets', 'title', 'volumeLb']);
  assert.ok(!JSON.stringify(shares).includes('Private session note'));
  assert.equal(await timeline.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  const sync = page.waitForResponse(response => response.url().endsWith('/push_snapshot'));
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await sync;
  await click('Close timeline');
  assert.equal(await timeline.locator('article').count(), 0);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!stored.includes('Our private session') && !stored.includes('data:image/jpeg'));
  console.log('PASS selected workout, original photo withheld, preview, retry without duplicate, narrow screen, close');
  await page.reload();
  await together();
  await click('Open timeline');
  await timeline.getByText('Our private session').waitFor();
  page.once('dialog', dialog => dialog.accept());
  await click('Remove');
  await timeline.getByText('Removed from the timeline.').waitFor();
  assert.equal(posts.length, previous.length);
  assert.equal(await timeline.getByText('Our private session').count(), 0);
  assert.ok(uploads.length > 0);
  for (const marker of ['Our private session', 'Private session note', 'data:image/jpeg', calls[0].ownerKey]) {
    assert.ok(!JSON.stringify(uploads).includes(marker));
  }
  await timeline.getByLabel('Workout recap').selectOption({ index: 1 });
  await click('Share privately');
  await timeline.getByText('Shared with Taylor.').waitFor();
  assert.ok(posts[0].recap && !posts[0].photo);
  await picker.setInputFiles({ name: 'private.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  await image.waitFor();
  await click('Share privately');
  await timeline.getByAltText('Shared training photo').waitFor();
  assert.ok(posts[0].photo && !posts[0].recap);
  await page.evaluate(() => {
    localStorage.setItem('jnt2_sync_profile', 'changed');
    dispatchEvent(new Event('storage'));
  });
  await timeline.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS local delete credential, reload, removal, no leakage to partner snapshots and profile change');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
