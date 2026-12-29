// Production bundle with a disposable local workout. Block all external traffic.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile } = await import('./helpers.ts');
const { createCustomWorkoutSession } = await import('../src/engine/customWorkouts.ts');
const { pairExercises } = await import('../src/engine/supersets.ts');
const server = await preview({
  configFile: false, build: { outDir: process.env.JNT2_SHORTCUTS_DIST ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const now = Date.parse('2026-12-28T14:00:00Z');
const errors = [];
const tap = (scope, name) => scope.getByRole('button', { name, exact: true }).tap();
const done = (page, count) => page.locator('[role="progressbar"][aria-label="Sets completed"][aria-valuenow="' + count + '"]').waitFor();
const current = page => page.locator('.log-set[data-current="true"]');
const active = (page, name) => page.locator('.exercise-card-active').getByRole('heading', { name, exact: true }).waitFor();

function read(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('activeSessions').objectStore('activeSessions').getAll();
      request.onsuccess = () => { db.close(); resolve(request.result[0]); };
      request.onerror = () => reject(request.error);
    };
  }));
}

let browser;
try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  for (const [workoutView, paired] of [['focus', false], ['full', false], ['focus', true]]) {
    const owner = profile({ id: 'stations', name: 'Taylor', gender: 'female', workoutView, autoStartRest: false });
    let draft = createCustomWorkoutSession(owner, {
      id: 'gym', name: 'Stations', createdAt: 100, updatedAt: 100,
      exercises: [
        { id: 'a', exerciseId: 'curl', name: 'Curl', sets: [
          { id: 'a1', mode: 'standard', reps: 8 }, { id: 'a2', mode: 'standard', reps: 8 },
        ] },
        { id: 'b', exerciseId: 'dip', name: 'Dip', sets: [{ id: 'b1', mode: 'standard', reps: 10 }] },
        ...(paired ? [{ id: 'c', exerciseId: 'row', name: 'Row', sets: [{ id: 'c1', mode: 'standard', reps: 10 }] }] : []),
      ],
    }, now - 60000);
    if (paired) draft = pairExercises(draft, draft.exercises[0].slotId, draft.exercises[1].slotId, now - 59000);
    const context = await browser.newContext({
      viewport: { width: workoutView === 'focus' ? 320 : 390, height: 780 }, hasTouch: true,
      timezoneId: 'America/New_York', reducedMotion: 'reduce',
    });
    context.setDefaultTimeout(8500);
    await context.clock.setFixedTime(new Date(now));
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(({ owner, draft }) => {
      if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
      localStorage.setItem('jnt2_locked_profile', owner.id);
      const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('profiles', { keyPath: 'id' }).put(owner);
        open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
        open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
        open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
        open.result.createObjectStore('runs', { keyPath: 'runId' });
      };
      open.onsuccess = () => open.result.close();
    }, { owner, draft });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    await done(page, 0);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    if (engine === chromium) await context.setOffline(true);
    const set = current(page);
    const load = set.locator('input').first();
    const reps = set.locator('input').last();
    const rir = set.locator('select');
    const repeat = 'Quick repeat · 22.5 lb × 7';
    await load.fill('22.5');
    await reps.fill('7');
    await rir.selectOption('1');
    await tap(set, 'Log set');
    await done(page, 1);
    if (paired) {
      await active(page, 'Dip');
      await tap(set, 'Machine busy');
      await active(page, 'Row');
      await page.reload();
      await active(page, 'Row');
      await load.fill('45');
      await tap(set, 'Log set');
      await done(page, 2);
      await active(page, 'Dip');
      await page.reload();
      await active(page, 'Dip');
      await load.fill('0');
      await tap(set, 'Log set');
      await done(page, 3);
      await active(page, 'Curl');
      await context.close();
      console.log('PASS deferring a superset mid-rotation and returning to its second member after reload');
      continue;
    }
    const logged = await read(page);
    await rir.selectOption('3');
    await tap(set, repeat);
    assert.equal(await load.inputValue(), '22.5');
    assert.equal(await reps.inputValue(), '7');
    assert.equal(await rir.inputValue(), '3');
    assert.deepEqual(await read(page), logged);
    await load.fill('0');
    page.once('dialog', dialog => dialog.dismiss());
    await tap(set, repeat);
    assert.equal(await load.inputValue(), '0', 'declining must preserve zero');
    page.once('dialog', dialog => dialog.accept());
    await tap(set, repeat);
    assert.equal(await load.inputValue(), '22.5');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await tap(set, 'Machine busy');
    await active(page, 'Dip');
    await tap(page, 'Open exercise navigator');
    await page.getByRole('button', { name: /Go to Curl.*Machine busy/ }).waitFor();
    await tap(page, 'Return to current set');
    await tap(page, 'Return to Curl');
    await active(page, 'Curl');
    assert.equal(await load.inputValue(), '22.5');
    await tap(set, 'Machine busy');
    await active(page, 'Dip');
    await page.reload();
    await active(page, 'Dip');
    await page.getByRole('button', { name: 'Return to Curl' }).waitFor();
    assert.deepEqual(await read(page), logged, 'deferring never edits the saved workout');
    await tap(page, 'Pause workout');
    // Focus the load as soon as resume unlocks it, before the scheduled
    // scroll to this set. A late focus change would interrupt typing.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[role="dialog"]')) return;
        const input = document.querySelector('.log-set[data-current="true"] input:enabled');
        if (!input || input.closest('[inert]')) return;
        input.focus();
        if (document.activeElement === input) observer.disconnect();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'inert'] });
    });
    await tap(page, 'Resume workout');
    await page.getByRole('button', { name: 'Resume workout' }).waitFor({ state: 'detached' });
    await active(page, 'Dip');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await load.evaluate(input => document.activeElement === input), 'resume scroll must preserve input focus');
    await load.fill('0');
    await reps.fill('10');
    assert.equal(await load.inputValue(), '0');
    assert.equal(await reps.inputValue(), '10');
    await tap(set, 'Log set');
    await done(page, 2);
    await active(page, 'Curl');
    assert.equal(await page.locator('.waiting-exercises').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Machine busy' }).count(), 0);
    assert.equal(await load.inputValue(), '22.5');
    assert.equal(await reps.inputValue(), '7');
    assert.equal(await rir.inputValue(), '3');
    assert.equal((await read(page)).exercises[0].sets[1].completed, false);
    await tap(set, 'Log set');
    await done(page, 3);
    const final = await read(page);
    assert.deepEqual(final.exercises.map(exercise => exercise.slotId), draft.exercises.map(exercise => exercise.slotId));
    assert.equal(final.exercises[0].sets[1].rir, 3);
    assert.equal(final.exercises[0].sets[1].actualReps, 7);
    assert.equal(final.exercises[0].sets[1].load, 22.5);
    await context.close();
    console.log('PASS ' + workoutView + ' quick repeat, pending values, defer, navigator, reload, pause and automatic return');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
