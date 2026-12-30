// Exercise both dock layouts and Settings in isolated synthetic profiles without external traffic.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const now = Date.parse('2026-12-28T14:00:00Z');
const lifter = profile({
  id: 'control-test', name: 'Taylor', currentWeek: 7, gender: 'female', autoStartRest: true,
  hapticsEnabled: false, soundEnabled: false, tone: 'off',
});
const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), now - 3723000);
const other = profile({ id: 'other-test', name: 'Sam', currentWeek: 2, gender: 'male' });
const history = [1, 2, 3, 4].map(day => completeSession(other, 1, day, now - (8 - day) * 86400000));
let browser;

try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, timezoneId: 'America/New_York', reducedMotion: 'reduce', colorScheme: 'dark',
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(10000);
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(({ lifter, draft, other, history }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_settings_sections:' + lifter.id, '{bad data');
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      const profiles = open.result.createObjectStore('profiles', { keyPath: 'id' });
      profiles.put(lifter);
      profiles.put(other);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      const sessions = open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      history.forEach(session => sessions.put(session));
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, draft, other, history });
  await context.addInitScript(() => {
    window.locks = [];
    Object.defineProperty(navigator, 'wakeLock', { value: {
      async request(kind) {
        window.locks.push(kind);
        if (window.locks.length === 1) throw new DOMException('Synthetic refusal', 'NotAllowedError');
        const lock = new EventTarget();
        lock.release = async () => { window.locks.push('released'); lock.dispatchEvent(new Event('release')); };
        window.currentLock = lock;
        return lock;
      },
    } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const tap = name => button(name).tap();
  const dock = page.getByRole('group', { name: 'Workout controls' });
  const shot = async name => {
    if (process.env.JNT2_CONTROLS_SHOTS) await page.screenshot({ path: process.env.JNT2_CONTROLS_SHOTS + '/' + name + '.png' });
  };
  await page.goto(origin);
  await dock.waitFor();
  // A refused request must leave the workout usable. Reacquire after OS release
  // on foregrounding and avoid a second lock on duplicate visibility events.
  const locks = () => page.evaluate(() => window.locks);
  await page.waitForFunction(() => window.locks.length === 1);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => !!window.currentLock);
  await page.evaluate(async () => {
    await window.currentLock.release();
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.deepEqual(await locks(), ['screen', 'screen', 'released', 'screen']);
  for (const mode of ['Focus mode', 'Full view']) {
    for (const name of ['Open exercise navigator', 'Open rest timer', 'Pause workout', mode]) {
      await button(name).waitFor();
      assert.equal(await button(name).count(), 1);
    }
    for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const layout = await dock.evaluate(el => {
        const box = el.getBoundingClientRect();
        const buttons = Array.from(el.querySelectorAll('button'));
        return {
          visible: box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          targets: buttons.filter(button => {
            const rect = button.getBoundingClientRect();
            return rect.width >= 44 && rect.height >= 44 && button.scrollWidth <= rect.width + 1
              && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
          }).length,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        };
      });
      assert.deepEqual(layout, { visible: true, targets: 4, overflow: false }, mode + ' ' + width + 'px ' + JSON.stringify(layout));
      await shot(mode + '-' + width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await tap('Open exercise navigator');
    await tap('Return to current set');
    await tap('Open rest timer');
    await tap('Close rest timer dialog');
    await tap('Pause workout');
    await page.getByRole('dialog', { name: 'Workout paused' }).waitFor();
    assert.ok(await page.locator('.workout-controls').evaluate(el => !!el.closest('[inert]')));
    await page.waitForFunction(() => window.locks.at(-1) === 'released');
    const paused = await locks();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.deepEqual(await locks(), paused);
    await tap('Resume workout');
    await page.waitForFunction(() => window.locks.at(-1) === 'screen');
    assert.deepEqual(await locks(), [...paused, 'screen']);
    await tap('Together');
    await dock.waitFor({ state: 'detached' });
    await tap('Today');
    await dock.waitFor();
    await tap(mode);
    await button(mode === 'Full view' ? 'Focus mode' : 'Full view').waitFor();
    await shot('top-' + mode);
  }
  console.log('PASS screen wake lock refusal, reacquisition, release on pause and single resume');
  console.log('PASS compact dock controls, targets, pause lock and Together in Full and Focus at four widths');
  await tap('Settings');
  await button('Export').waitFor();
  await page.locator('.gym-settings summary').tap();
  await tap('Add gym');
  await tap('Collapse all');
  assert.equal(await page.locator('.settings-section [aria-expanded=true]').count(), 0);
  assert.equal(await page.locator('.gym-settings[open]').count(), 0);
  await page.locator('.gym-settings summary').tap();
  await button('Cancel').waitFor();
  await button('Training days').press('Enter');
  assert.equal(await button('Training days').getAttribute('aria-expanded'), 'true');
  await button('Training days').press('Space');
  assert.equal(await button('Training days').getAttribute('aria-expanded'), 'false');
  await page.reload();
  await tap('Settings');
  await button('Add gym').waitFor();
  await shot('settings');
  assert.equal(await button('Local backups').getAttribute('aria-expanded'), 'false');
  assert.equal(await button('Export').count(), 0);
  await tap('Expand all');
  await button('Export').waitFor();
  await button('Check for updates').waitFor();
  await tap('Collapse all');
  await page.evaluate(id => localStorage.setItem('jnt2_locked_profile', id), other.id);
  await page.reload();
  await tap('Settings');
  await button('Export').waitFor();
  await tap('Collapse all');
  await tap('Today');
  assert.equal(await dock.count(), 0);
  await tap('Back up now');
  await button('Export').waitFor();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#backups h2 button'));
  assert.equal(await button('Local backups').getAttribute('aria-expanded'), 'true');
  assert.equal(await button('Appearance').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(errors, []);
  console.log('PASS per-profile category memory, corrupt preferences, retained forms, keyboard access and backup prompt');
} finally {
  await browser?.close();
  if (server.httpServer.listening) await server.close();
}
