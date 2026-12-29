// Test a production build with only a synthetic local owner and a fake Corner export.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const owner = profile({
  id: 'companion-test', name: 'Taylor', gender: 'female', currentWeek: 3, currentDay: 1,
  colorTheme: 'blue', appearanceMode: 'dark', schedule: { anchor: '2026-12-14', days: [0, 1, 3, 4], moves: {} },
});
const sessions = Array.from({ length: 8 }, (_, i) => {
  const session = completeSession(owner, 1 + Math.floor(i / 4), i % 4 + 1,
    Date.parse('2026-12-14T15:00Z') + (7 * Math.floor(i / 4) + owner.schedule.days[i % 4]) * 86400000);
  session.completedTime = session.updatedTime = session.startTime + 45 * 60000;
  session.timer = { accumulatedMs: 45 * 60000, runningSince: null };
  return session;
});
const health = {
  environment: 'SYNTHETIC DEMO', weekly: { day: '2026-12-28' }, units: { sleep: 'h', distance: 'mi', hrv: 'ms', rhr: 'bpm' },
  records: [
    { kind: 'sleep', sleep: 7.75, score: 91, notes: 'no-private-values' },
    { kind: 'daily', rhr: 54 }, { kind: 'hrv', hrv: 46 }, { kind: 'hrv', day: '2026-12-27', hrv: 44 },
    { kind: 'session', subtype: 'running', distance: 6.2, load: 77 },
    { kind: 'plan', sport: 'BJJ', minutes: 90, time: '18:00', source: 'manual' },
  ].map((row, i) => ({ day: '2026-12-28', source: 'garmin', id: String(i), ...row })),
};
const file = data => ({ name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
const errors = [];
const forbidden = [];
// The service worker controls the page after reload. Serve the fixture at
// the loopback origin so both WebKit and Chromium see the same response.
const photoReads = [];
let reads = 0;
const server = await preview({
  configFile: false, build: { outDir: process.env.JNT2_TEST_DIST || 'dist' }, preview: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'synthetic-corner-export',
    configurePreviewServer({ middlewares }) {
      middlewares.use((req, res, next) => {
        const photo = req.url.match(/\/assets\/(alpine|dusk|evergreen|pacific)-[\w-]+\.webp/);
        if (!photo) return next();
        photoReads.push(photo[1]);
        // A corrupt download must not poison the cache.
        if (photoReads.length === 1) {
          res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store' }).end('bad');
        } else next();
      });
      middlewares.use('/api/export/json', (req, res) => {
        if (req.method !== 'GET') {
          forbidden.push(req.method);
          res.writeHead(405).end();
          return;
        }
        reads++;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(health));
      });
    },
  }],
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'en-US', reducedMotion: 'reduce', timezoneId: 'America/New_York',
  });
  context.setDefaultTimeout(12000);
  await context.clock.setFixedTime(new Date('2026-12-28T15:00Z'));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') {
      forbidden.push(url.origin); return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(err.message));
  const btn = name => page.getByRole('button', { name, exact: true });
  const go = name => btn(name).click();
  const checkWidth = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.goto(origin);
  await btn('Import existing backup').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.locator('input[accept*="json"]').setInputFiles(file({
    app: BACKUP_APP, version: SCHEMA_VERSION, profiles: [owner], sessions, runs: [], activeSessions: [], timestamp: 1000,
  }));
  await btn('Start workout').waitFor();
  await go('Settings');
  await page.locator('.wallpaper-choices').waitFor();
  const backdrop = key => page.waitForFunction(key => {
    const image = getComputedStyle(document.getElementById('root'), '::before').backgroundImage;
    if (key === 'minimal') return image === 'none';
    if (key === 'shore') return image.includes('/coast-');
    return document.documentElement.dataset.wallpaperReady === key && image.includes('blob:');
  }, key);
  const fullSize = async key => {
    await backdrop(key);
    const smallestSide = await page.evaluate(async () => {
      const image = new Image();
      image.src = getComputedStyle(document.getElementById('root'), '::before').backgroundImage.split('"')[1];
      await image.decode();
      return Math.min(image.naturalWidth, image.naturalHeight);
    });
    assert.ok(smallestSide >= 2400, 'Full resolution ' + key);
  };
  assert.ok(await btn('Alpine').locator('span').evaluate(el => getComputedStyle(el).backgroundImage.includes('data:image/webp')));
  assert.deepEqual(photoReads, [], 'Install and previews download no full wallpapers');
  await go('Alpine');
  await page.getByText(/Unavailable. Showing Shore Acres/).waitFor();
  await backdrop('shore');
  await go('Retry wallpaper');
  await fullSize('alpine');
  await page.getByText(/Alpine · Ready offline/).waitFor();
  assert.deepEqual(photoReads, ['alpine', 'alpine']);
  if (engine === chromium) {
    await context.setOffline(true);
    await go('Pacific');
    await page.getByText(/Unavailable. Showing Shore Acres/).waitFor();
    await backdrop('shore');
    await context.setOffline(false);
  } else await go('Pacific');
  await fullSize('pacific');
  await page.evaluate(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = function (key, value) {
      if (String(key).includes('/evergreen-')) {
        Cache.prototype.put = put;
        return Promise.reject(new Error('Synthetic quota error'));
      }
      return put.call(this, key, value);
    };
  });
  await go('Evergreen');
  await fullSize('evergreen');
  await page.getByText(/Visible now. Check storage/).waitFor();
  await go('Retry wallpaper');
  await page.getByText(/Evergreen · Ready offline/).waitFor();
  await go('Dusk');
  await fullSize('dusk');
  await go('Minimal');
  await backdrop('minimal');
  await go('Shore Acres');
  await backdrop('shore');
  await go('Evergreen');
  await backdrop('evergreen');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'blue');
  await page.getByText('Arrange Today cards', { exact: true }).click();
  await go('Move Weekly goal up');
  await page.locator('.dashboard-order li').nth(2).getByText('Weekly goal').waitFor();
  await go('Today');
  await page.locator('.today-dashboard[data-arranged="true"]').waitFor();
  assert.ok(await page.locator('.today-goal').evaluate(el => el.nextElementSibling.classList.contains('today-week')));
  await checkWidth();
  await page.reload();
  await btn('Start workout').waitFor();
  await backdrop('evergreen');
  const cached = await page.evaluate(async () => {
    const urls = async key => (await (await caches.open(key)).keys()).map(req => req.url);
    return {
      app: await urls((await caches.keys()).find(key => key.startsWith('jnt2-app-'))),
      photos: await urls('jnt2-wallpapers-v1'),
    };
  });
  for (const name of ['alpine', 'pacific', 'evergreen', 'dusk']) {
    assert.ok(!cached.app.some(url => url.includes('/' + name + '-')));
    assert.ok(cached.photos.some(url => url.includes('/' + name + '-')));
  }
  assert.deepEqual(photoReads, ['alpine', 'alpine', 'pacific', 'evergreen', 'evergreen', 'dusk']);
  console.log('PASS six wallpapers, on-demand originals, offline retries, quota, accent, local card order and reload');

  await go('Settings');
  assert.ok(await btn('Choose Corner file').isDisabled());
  assert.equal(await btn('Read from private Corner').count(), 0);
  await page.getByLabel('Allow one read for Taylor').check();
  const picker = page.getByLabel('Corner summary file');
  await picker.setInputFiles(file({ records: [] }));
  await page.getByText(/Could not read this file/).waitFor();
  await picker.setInputFiles(file(health));
  await page.getByText(/Ready on Today for Taylor/).waitFor();
  assert.ok(await btn('Choose Corner file').isDisabled());
  await go('Today');
  const garmin = page.getByRole('region', { name: 'Garmin summary' });
  await garmin.waitFor();
  const summary = await garmin.innerText();
  for (const metric of ['7h 45m', '91/100', '54 bpm', '44 → 46 ms', '6.2 mi', '77', 'BJJ', '90 min', '~']) {
    assert.ok(summary.includes(metric), metric);
  }
  assert.ok(!summary.includes('no-private-values'));
  assert.equal(reads, 0);
  for (const width of [320, 440, 850, 1440]) {
    await page.setViewportSize({ width, height: width > 800 ? 960 : 790 });
    await checkWidth();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await go('Settings');
  await go('Remove summary');
  await go('Today');
  assert.equal(await garmin.count(), 0);
  // Simulate embedding a private copy without ever reaching an actual dashboard.
  await page.evaluate(() => history.pushState(null, '', '/jt/'));
  await go('Settings');
  assert.equal(reads, 0);
  await page.getByLabel('Allow one read for Taylor').check();
  await go('Read from private Corner');
  await page.getByText(/Ready on Today for Taylor/).waitFor();
  assert.equal(reads, 1);
  await page.evaluate(() => history.replaceState(null, '', '/'));
  await go('Today');
  await garmin.waitFor();
  if (engine === chromium) await context.setOffline(true);
  await page.reload();
  await btn('Start workout').waitFor();
  assert.equal(await garmin.count(), 0);
  assert.equal(reads, 1);
  await backdrop('evergreen');
  console.log('PASS opt-in Corner file, private read-only refresh, no background traffic and removal');

  await go('Start workout');
  const pickerA = page.getByLabel('Pair Back Squat with');
  const partner = await pickerA.locator('option').nth(1).getAttribute('value');
  await pickerA.selectOption(partner);
  await page.waitForFunction(id => document.querySelector('.superset-picker select')?.value === id, partner);
  await go('Focus mode');
  const active = page.locator('.exercise-card-active');
  const first = await active.getAttribute('data-date');
  await btn('Full view').waitFor();
  const secondName = await pickerA.locator('option:checked').textContent();
  assert.ok(secondName.includes((await page.locator('.focus-next strong').innerText()).replace('Next · ', '')));
  await go('Log set');
  await page.locator('.exercise-card-active[data-date="' + partner + '"]').waitFor();
  await page.reload();
  await page.locator('.exercise-card-active[data-date="' + partner + '"]').waitFor();
  const loads = active.locator('.log-set input');
  await loads.first().fill('95');
  await loads.last().fill('6');
  await go('Log set');
  await page.locator('.exercise-card-active[data-date="' + first + '"]').waitFor();
  await page.getByText('Exercise tools & notes', { exact: true }).click();
  await pickerA.selectOption('');
  await page.waitForFunction(() => document.querySelector('.superset-picker select')?.value === '');
  await checkWidth();
  // Migrate hashed images from older installations, including an
  // optionally restored wallpaper that was never tapped in this install.
  const legacy = await browser.newContext();
  // Keep the seeding tab alive. WebKit can discard an ephemeral cache
  // when the last page navigates before a service worker takes over.
  const seed = await legacy.newPage();
  await seed.goto(origin + '/version.json');
  const dusk = cached.photos.find(url => url.includes('/dusk-'));
  await seed.evaluate(async url => (await caches.open('jnt2-app-legacy')).add(url), dusk);
  const count = photoReads.length;
  const upgrade = await legacy.newPage();
  await upgrade.goto(origin);
  await upgrade.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await upgrade.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(await upgrade.evaluate(() => caches.has('jnt2-app-legacy')), false);
  await upgrade.locator('input[accept*="json"]').setInputFiles(file({
    app: BACKUP_APP, version: SCHEMA_VERSION, profiles: [{ ...owner, wallpaper: 'dusk' }], sessions, runs: [], activeSessions: [], timestamp: 1000,
  }));
  await upgrade.waitForFunction(() => document.documentElement.dataset.wallpaperReady === 'dusk');
  assert.equal(photoReads.length, count);
  await legacy.close();
  console.log('PASS restored profile reuses cached photo from prior offline installation');
  assert.deepEqual(errors, []);
  assert.deepEqual(forbidden, []);
  console.log('PASS superset next preview, committed alternation, reload, unpair and offline logging');
} finally {
  await browser?.close();
  await server.close();
}
