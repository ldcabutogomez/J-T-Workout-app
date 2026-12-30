// Run against a local production build with sync disabled. Use only disposable browser storage.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const errors = [];
let browser;
try {
  // Playwright forces Chromium loopback traffic through its proxy, even with a bypass.
  // Use Chromium's own flags so the local preview remains reachable while external requests stay blocked.
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/New_York',
    viewport: { width: 390, height: 844 }, colorScheme: 'light', deviceScaleFactor: 2,
  });
  context.setDefaultTimeout(9000);
  await context.clock.setFixedTime(new Date('2026-12-28T15:00Z'));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const nav = name => page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name, exact: true }).tap();
  const checkWidth = async () => {
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(size[0] <= size[1] + 1, JSON.stringify(size));
  };
  const lifters = [
    profile({ id: 'owner-a', name: 'Casey', cycleId: 'c11', gender: 'female', appearanceMode: 'dark' }),
    profile({ id: 'owner-b', name: 'Jamie', gender: 'male', appearanceMode: 'light' }),
  ];
  const now = Date.parse('2026-12-28T15:00Z');
  const sessions = Array.from({ length: 52 }, (_, i) => {
    const row = completeSession(lifters[0], 1 + Math.floor((i % 48) / 4), (i % 4) + 1, now - (52 - i) * 86400000);
    row.cycleId = i < 48 ? 'c1' : 'c2';
    if (i === 48) for (const set of row.exercises[0].sets) set.load = 400;
    if (i === 2) row.rollover = true;
    if (i === 1) Object.assign(row, { isPartial: true, status: 'partial' });
    if (i === 4) row.note = 'Before sunrise';
    if (i === 6) row.exercises[0].userNote = 'Blue pin 7';
    return row;
  });
  await page.goto(origin + '/version.json');
  await page.evaluate(async ({ lifters, sessions, now }) => {
    localStorage.setItem('jnt2_locked_profile', lifters[0].id);
    localStorage.setItem('jnt2_last_backup_at', String(now));
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('JackedAndTan2_LocalDB', 3);
      req.onupgradeneeded = () => {
        const db = req.result;
        const profiles = db.createObjectStore('profiles', { keyPath: 'id' });
        lifters.forEach(lifter => profiles.put(lifter));
        const records = db.createObjectStore('sessions', { keyPath: 'sessionId' });
        // Extend the fixture inside the browser to avoid transferring ten full cycles
        // over the test protocol. Unique notes, partials and rollovers stay in cycle 1.
        for (let i = 0; i < 480; i++) {
          const slot = i % 48;
          const sample = sessions[i < sessions.length ? i : slot];
          const row = i < sessions.length ? sample : structuredClone(sample);
          row.sessionId = 'history-' + i;
          row.cycleId = 'c' + (1 + Math.floor(i / 48));
          if (i >= sessions.length) {
            delete row.note;
            delete row.rollover;
            for (const ex of row.exercises) delete ex.userNote;
            row.status = 'completed';
            row.isPartial = false;
          }
          const delta = now - (480 - i) * 86400000 - row.startTime;
          row.startTime += delta;
          row.updatedTime += delta;
          row.completedTime += delta;
          for (const ex of row.exercises) for (const set of ex.sets) if (set.timestamp) set.timestamp += delta;
          records.put(row);
        }
        db.createObjectStore('activeSessions', { keyPath: 'profileId' });
        db.createObjectStore('runs', { keyPath: 'runId' });
        db.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { req.result.close(); resolve(); };
    });
  }, { lifters, sessions, now });
  await page.goto(origin);
  await button('Start workout').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (engine === webkit) {
    await context.unrouteAll();
    await page.reload();
    await button('Start workout').waitFor();
    await server.close();
  } else {
    await context.setOffline(true);
  }
  await page.reload();
  await button('Start workout').waitFor();
  await nav('Progress');
  const section = page.locator('#progress-history');
  const rows = section.locator('article');
  const search = section.getByLabel('Search exercises and notes');
  const filter = section.getByLabel('Filter sessions');
  const cycle = section.getByLabel('Show cycle');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 20);
  await section.getByText('Showing 20 of 480 sessions').waitFor();
  await button('Show 20 older sessions').tap();
  assert.equal(await rows.count(), 40);
  for (const term of ['sUnriSe', 'pin 7', 'press']) {
    await search.fill(term);
    await rows.first().waitFor();
    if (term !== 'press') assert.equal(await rows.count(), 1);
    else assert.ok(await rows.count() > 1);
  }
  await search.fill('');
  for (const value of ['partial', 'rollover', 'pr']) {
    await filter.selectOption(value);
    await rows.first().waitFor();
    if (value !== 'pr') assert.equal(await rows.count(), 1);
    assert.match(await rows.first().innerText(), new RegExp(value, 'i'));
  }
  await filter.selectOption('all');
  await cycle.selectOption('c1');
  await button('Show 20 older sessions').tap();
  assert.equal(await rows.count(), 40);
  await button('Show 8 older sessions').waitFor();
  const record = rows.nth(27).locator('button[aria-expanded]');
  await record.tap();
  await record.evaluate(item => item.scrollIntoView({ block: 'center' }));
  const leftAt = await page.evaluate(() => window.scrollY);
  await nav('Together');
  await nav('Progress');
  await record.waitFor();
  assert.equal(await cycle.inputValue(), 'c1');
  assert.equal(await record.getAttribute('aria-expanded'), 'true');
  const returned = await page.evaluate(() => window.scrollY);
  assert.ok(leftAt > 1000 && Math.abs(leftAt - returned) < 8, 'Scroll changed from ' + leftAt + ' to ' + returned);
  await page.setViewportSize({ width: 320, height: 640 });
  await checkWidth();
  await search.fill('sunrise');
  await nav('Today');
  console.log('PASS history search, filters, paging and scroll through Together');

  for (const lifter of lifters) {
    if (lifter === lifters[1]) {
      await button('Settings').tap();
      page.once('dialog', async dialog => {
        assert.match(dialog.message(), /Switch who uses this phone/);
        await dialog.accept();
      });
      await button('Switch who uses this phone').tap();
      await page.getByRole('button', { name: /Jamie/ }).tap();
      await nav('Progress');
      await search.waitFor({ state: 'detached' });
      await section.getByText('No session records yet.').waitFor();
      await nav('Today');
    }
    await button('Start workout').tap();
    const figure = page.locator('figure[aria-label^="Muscles worked:"]');
    await figure.waitFor();
    await page.getByRole('button', { name: 'Log set' }).first().tap();
    await page.waitForFunction(() => document.querySelector('figure[aria-label^="Muscles worked:"]')?.getAttribute('aria-label')?.includes('no completed sets yet') === false);
    const images = await figure.locator('image').evaluateAll(async items => Promise.all(
      [...new Set(items.map(item => item.getAttribute('href')))].map(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return [url.split('/').at(-1), image.naturalWidth, image.naturalHeight];
      })));
    for (const side of ['front', 'back']) assert.ok(images.some(([name, w, h]) =>
      name === lifter.gender + '-' + side + '.webp' && w === 1024 && h === 1536));
    await checkWidth();
  }
  assert.deepEqual(errors, []);
  console.log('PASS offline first workouts, both profiles, anatomy views, light and dark');
} finally {
  await browser?.close();
  if (server.httpServer.listening) await server.close();
}
