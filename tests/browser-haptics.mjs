// Production assets, disposable storage, synthetic lifters, no external traffic.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const errors = [];
const now = Date.parse('2026-12-28T14:00:00Z');
const owner = profile({ id: 'test-focus', name: 'Taylor', gender: 'female', autoStartRest: true, soundEnabled: false, currentWeek: 7 });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const tap = (page, name) => button(page, name).tap();
const current = page => page.locator('.log-set[data-current="true"]');
const done = (page, count) => page.locator('[role="progressbar"][aria-label="Sets completed"][aria-valuenow="' + count + '"]').waitFor();
let browser;

async function fresh(lifter, draft, mode) {
  const context = await browser.newContext({
    userAgent: mode === 'android' ? 'Mozilla/5.0 (Linux; Android 16) Chrome/142.0 Mobile' :
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 Version/26.5 Mobile/15E148 Safari/604.1',
    isMobile: true, serviceWorkers: 'block',
    viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'America/New_York', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(8500);
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(({ lifter, draft, mode }) => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    window.signals = [];
    if (mode === 'android') {
      Object.defineProperty(navigator, 'vibrate', { value: p => { window.signals.push(p); return true; } });
    } else {
      Object.defineProperty(navigator, 'vibrate', { value: undefined });
      // Linux runners lack Apple's native switch. Exercise the same feature
      // detection and touch path without claiming to simulate the Taptic Engine.
      if (mode === 'iphone' && !('switch' in HTMLInputElement.prototype)) {
        Object.defineProperty(HTMLInputElement.prototype, 'switch', { get() { return this.hasAttribute('switch'); } });
      }
      document.addEventListener('click', event => {
        if (event.target.matches('input[switch]')) window.signals.push(event.isTrusted ? 'direct' : 'script');
      }, true);
    }
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, draft, mode });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await done(page, 0);
  return page;
}

function read(page, store = 'activeSessions') {
  return page.evaluate(name => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => { db.close(); resolve(request.result[0]); };
      request.onerror = () => reject(request.error);
    };
  }), store);
}

function abortNextDraft(page) {
  return page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'activeSessions') {
        IDBObjectStore.prototype.put = put;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
}

// Tap the same screen coordinates as a finger. Sending a click directly to
// the accessible button would bypass the switch and give false confidence.
async function press(page, control) {
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const surface = await page.evaluate(([x, y]) => {
    const input = document.elementFromPoint(x, y);
    return input?.matches('input[switch][aria-hidden="true"][tabindex="-1"]') &&
      getComputedStyle(input).opacity === '0' && getComputedStyle(input).appearance !== 'none';
  }, [x, y]);
  assert.ok(surface, 'direct native hit target on ' + await control.innerText());
  await page.touchscreen.tap(x, y);
}

try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });

  for (const focus of [false, true]) {
    const lifter = { ...owner, ...(focus ? { colorTheme: 'blue', appearanceMode: 'dark' } : {}), workoutView: focus ? 'focus' : 'full' };
    const page = await fresh(lifter, createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), now - 120000), 'iphone');
    const before = await read(page);
    const row = current(page);
    const nums = row.locator('input[type=number]');
    await nums.first().fill('155');
    await nums.last().fill('1');
    await row.locator('select').selectOption('0');
    const inc = button(row, 'Increase Achieved reps');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await inc.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      assert.ok((await nums.last().boundingBox()).width >= 32, 'usable number field at ' + width);
      if (process.env.JNT2_EVIDENCE) await page.screenshot({
        path: process.env.JNT2_EVIDENCE + '/tap-' + (focus ? 'focus' : 'full') + '-' + width + '.png',
      });
    }
    await inc.locator('..').locator('input[switch]').evaluate(input => input.click());
    assert.equal(await nums.last().inputValue(), '1', 'synthetic switch clicks are ignored');
    await page.evaluate(() => { window.signals = []; });
    if (engine === chromium) {
      const swipe = await page.context().newCDPSession(page);
      const { x, y, width, height } = await inc.boundingBox();
      for (const [type, offset] of [['touchStart', 0], ['touchMove', -14], ['touchCancel', 0]]) {
        await swipe.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchCancel' ? [] : [{ x: x + width / 2, y: y + height / 2 + offset }],
        });
      }
      await swipe.detach();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await nums.last().inputValue(), '1', 'a swipe must not edit the set');
    }
    await press(page, inc);
    assert.equal(await nums.last().inputValue(), '2');
    await inc.press('Enter');
    assert.equal(await nums.last().inputValue(), '3', 'keyboard button action fires once');
    await nums.last().fill('1');
    assert.deepEqual(await page.evaluate(() => window.signals), ['direct']);
    await abortNextDraft(page);
    await press(page, button(row, 'Log set'));
    await button(page, 'Retry save').waitFor();
    assert.deepEqual(await read(page), before, 'a tick cannot confirm a failed save');
    await done(page, 0);
    await tap(page, 'Retry save');
    await done(page, 1);
    let stored = await read(page);
    assert.equal(stored.exercises.flatMap(e => e.sets).filter(s => s.completed).length, 1);
    assert.deepEqual(await page.evaluate(() => window.signals), ['direct', 'direct']);
    const restKey = 'jnt2_active_timer_target:' + lifter.id;
    await page.waitForFunction(k => Number(localStorage.getItem(k)) > Date.now(), restKey);
    const end = await page.evaluate(k => Number(localStorage.getItem(k)), restKey);
    const pauseAt = now + 17_000;
    await page.clock.setFixedTime(new Date(pauseAt));
    const backoff = page.getByPlaceholder('Back-off load (lb)');
    await backoff.fill('115');
    if (focus) {
      await tap(page, 'Use load');
      await nums.first().fill('175');
    }
    if (!focus) {
      await abortNextDraft(page);
      await tap(page, 'Pause workout');
      await button(page, 'Retry save').waitFor();
      assert.deepEqual(await read(page), stored, 'failed pause cannot stop the persisted workout');
      await tap(page, 'Retry save');
    } else await tap(page, 'Pause workout');
    const pause = page.getByRole('dialog', { name: 'Workout paused' });
    await pause.waitFor();
    await page.waitForFunction(k => document.querySelector('#root').inert && !localStorage.getItem(k), restKey);
    const frozen = await read(page);
    assert.equal(frozen.timer.runningSince, null);
    assert.equal(frozen.timer.accumulatedMs, 137_000);
    assert.equal(frozen.timer.pausedRestMs, end - pauseAt);
    assert.ok(frozen.timer.pausedSlotId);
    assert.ok(await page.locator('.log-set button').evaluateAll(buttons =>
      buttons.every(button => { button.focus(); return button.closest('[inert]') && document.activeElement !== button; })));
    assert.equal(await pause.getByRole('button').count(), 1);
    await page.keyboard.press('Escape');
    const later = pauseAt + 3_600_000;
    await page.clock.setFixedTime(new Date(later));
    await page.reload();
    await pause.waitFor();
    assert.deepEqual(await read(page), frozen);
    assert.equal(await pause.locator('.pause-time').innerText(), '2:17');
    for (const [width, height] of [[320, 568], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const box = await button(pause, 'Resume workout').boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height);
    }
    if (process.env.JNT2_EVIDENCE) await page.screenshot({ path: process.env.JNT2_EVIDENCE + '/paused-' + focus + '.png' });
    if (focus) await abortNextDraft(page);
    await press(page, button(pause, 'Resume workout'));
    if (focus) {
      await button(page, 'Retry save').waitFor();
      assert.deepEqual(await read(page), frozen, 'failed resume stays paused');
      await tap(page, 'Retry save');
    }
    await pause.waitFor({ state: 'detached' });
    await page.waitForFunction(k => Number(localStorage.getItem(k)) > Date.now(), restKey);
    stored = await read(page);
    assert.deepEqual(stored.timer, { accumulatedMs: 137_000, runningSince: later });
    assert.equal(await page.evaluate(k => Number(localStorage.getItem(k)), restKey), later + end - pauseAt);
    if (focus) assert.equal(await nums.first().inputValue(), '175', 'pending load survives pause and reload');
    else assert.equal(await backoff.inputValue(), '115', 'pending back-off choice survives pause and reload');
    assert.deepEqual(stored.exercises, frozen.exercises);
    console.log('PASS paused timers, logging lock, failed write, reload, pending input and resume in ' + (focus ? 'Focus' : 'Full'));
    await tap(page, 'Settings');
    const test = button(page, 'Test iPhone tap');
    await press(page, test);
    await page.getByText(/Taps received · 1/).waitFor();
    const toggle = page.getByRole('switch', { name: /^Vibration/ });
    await toggle.tap();
    await page.locator('.ios-tap-surface').first().waitFor({state:'detached'});
    assert.ok(await test.isDisabled());
    assert.equal((await read(page,'profiles')).hapticsEnabled, false);
    await page.reload();
    await done(page, 1);
    assert.equal(await page.locator('input[switch]').count(), 0);
    await tap(page,'Settings');
    await toggle.tap();
    await test.waitFor();
    await page.waitForSelector('.ios-tap-surface');
    await press(page,button(page, 'Program'));
    await page.getByRole('heading', { name:'Program', exact:true }).waitFor();
    assert.deepEqual(await read(page), stored);
    await page.context().close();
    console.log('PASS iPhone-style direct taps, single set, abort and retry, keyboard, preferences, reload and tabs in ' + (focus ? 'Focus' : 'Full'));
  }
  const android = await fresh(owner, createWorkoutSession(owner, getDayPrescription(7, 1, owner), now - 120000), 'android');
  await tap(android,'Settings');
  assert.equal(await android.locator('input[switch]').count(),0);
  await tap(android,'PR');
  assert.deepEqual(await android.evaluate(()=>window.signals.at(-1)),[40,40,40,40,100]);
  assert.deepEqual(errors,[]);
  console.log('PASS Android vibration uses its original pattern without a switch');
} finally {
  await browser?.close();
  await server.close();
}
