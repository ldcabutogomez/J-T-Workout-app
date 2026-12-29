// Production assets, disposable storage, synthetic lifters, no external traffic.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { createWorkoutSession, addExtraExercise } = await import('../src/engine/sessionEngine.ts');
const { createCustomWorkoutSession } = await import('../src/engine/customWorkouts.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const errors = [];
const now = Date.parse('2026-12-28T14:00:00Z');
const owner = profile({ id: 'test-focus', name: 'Taylor', gender: 'female', autoStartRest: true, currentWeek: 7 });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const tap = (page, name) => button(page, name).tap();
const current = page => page.locator('.log-set[data-current="true"]');
const pending = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('jnt2_pending_set_')).length);
const done = (page, count) => page.locator('[role="progressbar"][aria-label="Sets completed"][aria-valuenow="' + count + '"]').waitFor();
const nameOf = page => page.locator('.focus-head h1').innerText();
const log = page => tap(current(page), 'Log set');
const select = async (page, index) => {
  await tap(page, 'Open exercise navigator');
  await page.locator('.exercise-nav-jump').nth(index).tap();
};
let browser;

async function fresh(lifter, draft, history = []) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'America/New_York', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(8500);
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(({ lifter, draft, history }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      const sessions = open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      history.forEach(session => sessions.put(session));
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { lifter, draft, history });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await done(page, 0);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (engine === chromium) await context.setOffline(true);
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

try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  {
    const draft = createWorkoutSession(owner, getDayPrescription(7, 1, owner), now - 120000);
    const history = [1, 2].map(week => {
      const previous = completeSession(owner, week, 1, now - (7 - week) * 604800000);
      previous.completedTime = previous.updatedTime = previous.startTime + 45 * 60000;
      previous.timer = { runningSince: null, accumulatedMs: 45 * 60000 };
      return previous;
    });
    const page = await fresh(owner, draft, history);
    const before = await read(page);
    await page.locator('.workout-estimate time').waitFor();
    const inputs = current(page).locator('input');
    await inputs.first().fill('155');
    await inputs.last().fill('1');
    await current(page).locator('select').selectOption('0');
    await tap(page, 'Focus mode');
    await button(page, 'Full view').waitFor();
    assert.equal((await read(page, 'profiles')).workoutView, 'focus');
    assert.equal(await page.locator('.log-set').count(), 1);
    assert.deepEqual(await read(page), before);
    await select(page, 1);
    assert.equal(await nameOf(page), draft.exercises[1].exerciseName);
    await inputs.first().fill('0');
    await page.reload();
    assert.equal(await nameOf(page), draft.exercises[1].exerciseName);
    assert.equal(await inputs.first().inputValue(), '0');
    await tap(page, 'Reset edit');
    await select(page, 0);
    assert.equal(await inputs.first().inputValue(), '155');
    assert.equal(await inputs.last().inputValue(), '1');
    assert.equal(await current(page).locator('select').inputValue(), '0');
    assert.deepEqual(await read(page), before);
    await abortNextDraft(page);
    await log(page);
    await button(page, 'Retry save').waitFor();
    await done(page, 0);
    assert.equal(await pending(page), 1);
    assert.equal(await inputs.first().inputValue(), '155');
    assert.deepEqual(await read(page), before);
    await tap(page, 'Retry save');
    await done(page, 1);
    assert.equal(await pending(page), 0);
    await page.locator('.focus-rest[data-running="true"]').waitFor();
    await button(page, 'Use load').waitFor();
    assert.equal(await page.locator('.log-set').count(), 0);
    await page.getByPlaceholder('Back-off load (lb)').fill('115');
    await page.reload();
    assert.equal(await page.getByPlaceholder('Back-off load (lb)').inputValue(), '115');
    await tap(page, 'Use load');
    assert.equal(await inputs.first().inputValue(), '115');
    await tap(page, 'Pause workout');
    await page.getByText(/Paused · ~/).waitFor();
    assert.equal(await page.locator('.workout-estimate time').count(), 0);
    await tap(page, 'Resume workout');
    await tap(page, 'Open rest timer');
    await tap(page, 'Close rest timer dialog');
    await tap(page, 'Open exercise navigator');
    const dialog = page.getByRole('dialog', { name: 'Exercise navigator' });
    await tap(dialog, 'Move ' + draft.exercises[0].exerciseName + ' down');
    await dialog.locator('li:nth-child(2) [aria-current="step"]').waitFor();
    await tap(dialog, 'Return to current set');
    assert.equal(await inputs.first().inputValue(), '115');
    assert.equal((await read(page)).exercises[1].slotId, draft.exercises[0].slotId);
    await log(page);
    await done(page, 2);
    await tap(page, 'Undo last set');
    await done(page, 1);
    assert.equal((await read(page)).exercises[1].sets[1].completed, false);
    for (const [width, height] of [[320, 640], [390, 844], [844, 390], [1366, 900]]) {
      await page.setViewportSize({ width, height });
      if (width === 320) {
        await tap(page, 'Open exercise navigator');
        await tap(page, 'Return to current set');
        await page.waitForFunction(() => {
          const button = document.querySelector('.log-set button.bg-accent');
          return button.getBoundingClientRect().bottom <= document.querySelector('.coast-dock').getBoundingClientRect().top;
        });
      }
      for (const nav of [false, true]) {
        if (nav) await tap(page, 'Open exercise navigator');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        if (nav) await page.keyboard.press('Escape');
      }
    }
    await tap(page, 'Full view');
    await button(page, 'Focus mode').waitFor();
    assert.equal(await current(page).count(), 1);
    assert.equal((await read(page, 'profiles')).workoutView, 'full');
    await page.context().close();
    console.log('PASS view switching, estimate, reload, pending edits, abort, retry, back-off, rest, reorder, undo and four widths');
  }
  {
    const lifter = { ...owner, workoutView: 'focus', autoStartRest: false };
    const template = {
      id: 'circuit', name: 'Arms', createdAt: 100, updatedAt: 100,
      exercises: [
        { id: 'a', exerciseId: 'curl', name: 'Curl', sets: [{ id: 'drop', mode: 'drop', reps: 8, stages: 2 }] },
        { id: 'b', exerciseId: 'dip', name: 'Dip', sets: [{ id: 'last', mode: 'failure', reps: 0 }] },
      ],
    };
    const page = await fresh(lifter, createCustomWorkoutSession(lifter, template, now - 120000));
    await page.getByText('Learning your pace').waitFor();
    for (let count = 1; count <= 3; count++) {
      const inputs = current(page).locator('input');
      await inputs.first().fill(String(60 - count * 5));
      await inputs.last().fill('8');
      await log(page);
      await done(page, count);
      if (count === 2) {
        assert.equal(await nameOf(page), 'Dip');
        await select(page, 0);
        await button(page, 'Undo set 1').waitFor();
        await tap(page, 'Return to current set');
      }
    }
    await page.getByRole('heading', { name: 'All sets logged' }).waitFor();
    assert.equal(await read(page, 'sessions'), undefined);
    await tap(page, 'Finish workout');
    await page.locator('.session-view').waitFor({ state: 'detached' });
    assert.equal(await read(page), undefined);
    assert.equal((await read(page, 'sessions')).status, 'completed');
    assert.equal((await read(page, 'profiles')).currentWeek, 7);
    await page.context().close();
    console.log('PASS custom drop stages, failure set, completed review, explicit finish and unchanged program');
  }
  {
    const lifter = { ...owner, currentWeek: 12, workoutView: 'focus' };
    const draft = createWorkoutSession(lifter, getDayPrescription(12, 1, lifter), now - 120000);
    const page = await fresh(lifter, addExtraExercise(draft, 'Hip Thrust', [], now - 110000));
    await current(page).locator('input').first().fill('200');
    await log(page);
    await done(page, 1);
    await page.locator('.focus-optional').waitFor();
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuemax'), '1');
    await current(page).locator('input').first().fill('110');
    const confirmation = page.waitForEvent('dialog').then(async prompt => {
      const message = prompt.message();
      await prompt.dismiss();
      assert.match(message, /Unlogged inputs/);
    });
    await tap(page, 'Finish workout');
    await confirmation;
    assert.equal(await pending(page), 1);
    await tap(page, 'Full view');
    page.once('dialog', prompt => prompt.accept());
    await tap(page, 'Discard draft');
    await page.locator('.session-view').waitFor({ state: 'detached' });
    assert.equal(await pending(page), 0);
    await page.context().close();
    console.log('PASS optional work, finish warning, cancel and discard cleanup');
  }
  {
    const lifter = { ...owner, currentWeek: 1 };
    const page = await fresh(lifter, createWorkoutSession(lifter, getDayPrescription(1, 1, lifter), now - 60000));
    const jumps = () => page.evaluate(() => window.autoJumps);
    await page.evaluate(() => {
      window.autoJumps = [];
      const scroll = window.scrollTo;
      window.scrollTo = function (...args) {
        if (args[0]?.behavior && document.querySelector('.log-set[data-current="true"]')) {
          window.autoJumps.push(args[0].behavior);
        }
        return scroll.apply(this, args);
      };
    });
    await log(page);
    await done(page, 1);
    await tap(page, 'Settings');
    const toggle = page.getByRole('switch', { name: /^Auto-advance in Full view/ });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    assert.deepEqual(await jumps(), []);
    await toggle.tap();
    await page.locator('[role="switch"][aria-checked="true"]').filter({ hasText: 'Auto-advance in Full view' }).waitFor();
    await tap(page, 'Today');
    // Returning to a known exercise restores its cursor independently of logging.
    await page.waitForFunction(() => window.autoJumps.length === 1);
    assert.deepEqual(await jumps(), ['instant']);
    await page.evaluate(() => { window.autoJumps.length = 0; });
    await abortNextDraft(page);
    await log(page);
    await button(page, 'Retry save').waitFor();
    assert.deepEqual(await jumps(), []);
    assert.ok(await current(page).locator('input').first().isDisabled());
    await tap(page, 'Retry save');
    await done(page, 2);
    await page.waitForFunction(() => window.autoJumps.length === 1);
    assert.deepEqual(await jumps(), ['instant']);
    await tap(page, 'Undo set 2');
    await done(page, 1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await jumps(), ['instant']);
    await page.context().close();
    console.log('PASS Full view opt-in, no scroll until commit, reduced motion and no scroll on undo');
  }
  {
    const lifter = { ...owner, workoutView: 'focus' };
    const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), now - 60000);
    const page = await fresh(lifter, draft);
    const inputs = current(page).locator('input');
    await inputs.last().fill('7');
    await inputs.last().fill('1.5');
    assert.ok(await button(current(page), 'Log set').isDisabled());
    await select(page, 1);
    await select(page, 0);
    assert.equal(await inputs.last().inputValue(), '');
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (/^jnt2_(pending_set_|active_timer_target)/.test(key)) throw new DOMException('Full', 'QuotaExceededError');
        return setItem.call(this, key, value);
      };
    });
    await inputs.first().fill('165');
    await inputs.last().fill('1');
    await page.getByText(/This edit could not be stored/).waitFor();
    await page.getByText('Unlogged input', { exact: true }).waitFor();
    await select(page, 1);
    await select(page, 0);
    assert.equal(await inputs.first().inputValue(), '165');
    assert.equal(await inputs.last().inputValue(), '1');
    await log(page);
    await done(page, 1);
    await page.locator('.focus-rest[data-running="true"]').waitFor();
    assert.equal((await read(page)).exercises[0].sets[0].load, 165);
    await page.context().close();
    console.log('PASS invalid input does not resurrect a stale value, quota warning, in-tab recovery and timer');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
