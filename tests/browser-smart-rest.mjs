// Test production assets against disposable profiles and drafts with no outside requests.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';

register();
const { profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const { pairExercises } = await import('../src/engine/supersets.ts');
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-rest-'));
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const now = Date.parse('2026-12-28T14:00:00Z');
let server;
let browser;

try {
  await build({
    envFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': '""',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '""',
      'import.meta.env.VITE_VAPID_PUBLIC_KEY': '""',
    },
  });
  server = await preview({ configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });

  for (const auto of [true, false]) {
    const lifter = profile({
      id: 'rest-test', name: 'Taylor', currentWeek: 7, gender: 'female', autoStartRest: auto,
      workoutView: auto ? 'focus' : 'full', hapticsEnabled: false, soundEnabled: false, tone: 'off',
    });
    const session = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), now - 120000);
    const [first, second] = session.exercises;
    const draft = auto ? pairExercises(session, first.slotId, second.slotId, now) : session;
    const context = await browser.newContext({
      hasTouch: true, timezoneId: 'America/New_York', reducedMotion: 'reduce',
      viewport: auto ? { width: 390, height: 844 } : { width: 320, height: 568 }, serviceWorkers: 'block',
    });
    context.setDefaultTimeout(8000);
    await context.clock.setFixedTime(new Date(now));
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(({ lifter, draft }) => {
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
    }, { lifter, draft });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const tap = name => button(name).tap();
    const timerKey = 'jnt2_active_timer_target:' + lifter.id;
    const rest = seconds => page.waitForFunction(({ timerKey, seconds }) => {
      const end = Number(localStorage.getItem(timerKey));
      return end === (seconds ? Date.now() + seconds * 1000 : 0);
    }, { timerKey, seconds });
    const log = async count => {
      await page.locator('.log-set[data-current="true"]').getByRole('button', { name: 'Log set', exact: true }).tap();
      await page.locator('[role="progressbar"][aria-label="Sets completed"][aria-valuenow="' + count + '"]').waitFor();
    };
    await page.goto(origin);
    await tap('Open rest timer');
    const choice = page.getByLabel('Rest exercise');
    assert.equal(await choice.inputValue(), first.slotId);
    await tap('Set rest');
    const seconds = page.getByLabel('Rest seconds');
    await seconds.fill('0');
    assert.ok(await button('Save rest').isDisabled());
    await seconds.fill('105');
    assert.ok(await page.getByRole('dialog', { name: 'Rest timer' }).evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (auto) {
      // Interrupt the first preference write. The draft and the requested value must remain available.
      await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          const request = put.apply(this, args);
          if (this.name === 'profiles') {
            IDBObjectStore.prototype.put = put;
            request.addEventListener('success', () => this.transaction.abort());
          }
          return request;
        };
      });
      await tap('Save rest');
      await button('Retry save').waitFor();
      assert.equal(await seconds.inputValue(), '105');
      await rest(0);
      await tap('Retry save');
    } else {
      await tap('Save rest');
    }
    await button('Start 1:45').waitFor();
    await rest(0);
    await page.reload();
    await tap('Open rest timer');
    await button('Start 1:45').waitFor();

    if (auto) {
      await tap('Close rest timer dialog');
      await log(1);
      const active = id => page.locator('.exercise-card-active[data-date="' + id + '"]').waitFor();
      await active(second.slotId);
      await rest(0);
      await page.reload();
      await active(second.slotId);
      await tap('Open rest timer');
      assert.equal(await choice.inputValue(), second.slotId);
      await tap('Close rest timer dialog');
      await log(2);
      await active(first.slotId);
      await rest(105);
      await log(3);
      await active(second.slotId);
      await rest(0);
      console.log('PASS Focus starts preferred rest only on a saved round and clears it for the next pair');
    } else {
      await tap('Start 1:45');
      await rest(105);
      await tap('Edit rest');
      await tap('Use tier default · 4:00');
      await button('Start 4:00').waitFor();
      await rest(105);
      await tap('Close rest timer dialog');
      await log(1);
      await rest(105);
      await tap('Open rest timer');
      await tap('Skip Rest');
      await rest(0);
      await page.reload();
      await tap('Open rest timer');
      await button('Set rest').waitFor();
      console.log('PASS Full view validates and resets saved durations while manual timers remain independent');
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
