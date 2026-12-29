// Disposable data and loopback only. Set JNT2_WEBKIT=1 for the second browser engine.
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
const now = Date.parse('2026-12-28T14:00:00Z');
const lifter = profile({
  id: 'workout-ux', name: 'Taylor', autoAdvanceFull: true, largeGymMode: true, workoutView: 'full', currentWeek: 7, gender: 'female', autoStartRest: true,
  hapticsEnabled: false, soundEnabled: false, tone: 'off',
});
const draft = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), now - 3723000);
let browser;

try {
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, isMobile: true, timezoneId: 'America/New_York', reducedMotion: 'reduce', colorScheme: 'dark',
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  context.setDefaultTimeout(10000);
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(({ lifter, draft }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    localStorage.setItem('jnt2_settings_sections:' + lifter.id, JSON.stringify({ all: false, sections: {} }));
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      const profiles = open.result.createObjectStore('profiles', { keyPath: 'id' });
      profiles.put(lifter);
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
  const dock = page.getByRole('group', { name: 'Workout controls' });
  const read = store => page.evaluate(name => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = open.result.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result[0]);
      request.onerror = () => reject(request.error);
      open.result.close();
    };
  }), store);
  const set = page.locator('.log-set[data-current="true"]');
  const load = set.locator('input[type=number]').first();
  const log = set.getByRole('button', { name: 'Log set', exact: true });
  const centered = action => action.evaluate(element => {
    const { left, width, top, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
  const layout = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.goto(origin);
  await dock.waitFor();
  await tap('Settings');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('increment');
  const increment = page.getByLabel('Equipment increment');
  const barbell = page.getByLabel('Barbell (lb)', { exact: true });
  await increment.tap();
  await increment.press('End');
  await increment.press('Backspace');
  assert.equal(await increment.inputValue(), '');
  await increment.pressSequentially('2.5');
  assert.equal(await increment.inputValue(), '2.5');
  assert.equal((await read('profiles')).equipmentIncrement, 5);
  await increment.press('Enter');
  await page.locator('#equipment-goals input:enabled').first().waitFor();
  await layout();
  assert.equal((await read('profiles')).equipmentIncrement, 2.5);
  await barbell.fill('');
  await barbell.blur();
  assert.equal(await barbell.inputValue(), '45');
  await increment.fill('0.01');
  await increment.blur();
  assert.equal(await increment.inputValue(), '2.5');
  await increment.fill('5');
  await increment.press('Escape');
  await increment.blur();
  assert.equal(await increment.inputValue(), '2.5');
  await search.fill('not a real setting');
  await page.getByText(/No settings found/).waitFor();
  await search.fill('backups');
  await button('Export').waitFor();
  await search.clear();
  assert.equal(await button('Local backups').getAttribute('aria-expanded'), 'false');
  assert.equal(await button('Equipment & goals').getAttribute('aria-expanded'), 'false');
  await page.reload();
  await dock.waitFor();
  const stored = await read('profiles');
  assert.equal(stored.equipmentIncrement, 2.5);
  assert.equal(stored.barbellWeight, 45);
  assert.equal((await read('activeSessions')).settingsSnapshot.equipmentIncrement, 5);
  console.log('PASS decimal entry, invalid and canceled edits, active prescription, temporary search and category preferences');

  await page.getByText('Add workout note', { exact: true }).tap();
  const note = page.getByLabel('Workout note', { exact: true });
  await note.fill('Bench setup, pin 7');
  await page.getByText('Unsaved note', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('jnt2_pending_note_v1:'))));
  await page.reload();
  await dock.waitFor();
  assert.equal(await note.inputValue(), 'Bench setup, pin 7');
  await page.getByText('Workout note (saved)').waitFor();
  assert.equal((await read('activeSessions')).note, 'Bench setup, pin 7');
  const exercise = page.getByLabel('Exercise note', { exact: true }).first();
  await page.getByText('Add exercise note', { exact: true }).first().tap();
  await exercise.fill('Slightly wider grip');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await page.getByText('Exercise note (saved)').waitFor();
  assert.equal((await read('activeSessions')).exercises[0].userNote, 'Slightly wider grip');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('jnt2_pending_note_v1:'))), false);
  console.log('PASS focused workout note survives immediate reload, exercise note flushes when backgrounded');

  await tap('Open exercise navigator');
  await page.locator('.exercise-nav-jump:enabled').last().tap();
  await load.fill('102.5');
  await tap('Together');
  await tap('Today');
  await dock.waitFor();
  await layout();
  assert.equal(await load.inputValue(), '102.5');
  assert.ok(await centered(load));
  await page.reload();
  await dock.waitFor();
  await layout();
  assert.equal(await load.inputValue(), '102.5');
  assert.ok(await centered(load));
  assert.ok(!await load.evaluate(el => el === document.activeElement));
  await tap('Open exercise navigator');
  await page.locator('.exercise-nav-jump:enabled').first().tap();
  assert.ok(await page.locator('.log-set').evaluateAll(sets => sets.length > 1 && sets.every(set =>
    set.querySelector('legend')?.textContent.includes(' · Set '))));
  await log.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.matches('.log-set[data-current="true"]'));
  await page.keyboard.press('Tab');
  assert.ok(await set.evaluate(el => el.contains(document.activeElement)));
  for (const mode of ['Full view', 'Focus mode']) {
    if (mode === 'Focus mode') await tap(mode);
    for (const [width, height] of [[320, 568], [390, 844], [428, 926], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await tap('Open exercise navigator');
      await tap('Return to current set');
      await layout();
      assert.ok(await centered(log), mode + ' Log set at ' + width);
      assert.ok(await set.evaluate(field => {
        const input = field.querySelector('input[type=number]');
        const step = field.querySelector('button[data-haptic="step"]');
        return document.documentElement.scrollWidth <= innerWidth + 1
          && parseInt(getComputedStyle(input).fontSize) >= 22
          && step.offsetWidth >= 44 && step.offsetHeight >= 44;
      }), mode + ' Large gym mode at ' + width);
    }
  }
  await load.focus();
  await page.setViewportSize({ width: 844, height: 250 });
  await layout();
  assert.ok(await centered(load), 'active field during keyboard-sized viewport shrink');
  assert.ok(await load.evaluate(el => el === document.activeElement));
  assert.deepEqual(errors, []);
  console.log('PASS late-exercise restoration, keyboard progression, gym mode sizing and real Log set hit tests');
} finally {
  await browser?.close();
  if (server.httpServer.listening) await server.close();
}
