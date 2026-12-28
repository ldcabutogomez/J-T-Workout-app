// Run after a production build with sync disabled. Only synthetic, disposable local profiles.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
const errors = [];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const nav = (page, name) => button(page.getByRole('navigation', { name: 'Primary navigation' }), name).tap();
const slot = (page, id) => page.locator('[data-date="' + id + '"]');
const loads = (card, step = 5) => card.locator('input[step="' + step + '"]');
const values = locator => locator.evaluateAll(inputs => inputs.map(input => input.value));
const swap = card => card.locator('select[aria-label^="Swap"]');
const saved = page => page.getByText('Saved on this device', { exact: true }).waitFor();
// A successful machine reset remounts the row. Re-resolve the locator
// on each check so a detached field cannot report its former weight.
async function expectValue(input, expected) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (await input.inputValue() === expected) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(await input.inputValue(), expected);
}

async function fresh(week = 1, day = 1, options = {}) {
  const context = await browser.newContext({
    hasTouch: true, viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(6000);
  await context.clock.setFixedTime(new Date('2026-10-05T15:00Z'));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(profile => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', profile.id);
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(profile);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, {
    id: 'load-test', name: 'Rowan', gender: 'female', unit: 'lb', equipmentIncrement: 5, barbellWeight: 45,
    tone: 'minimal', currentWeek: week, currentDay: day,
    schedule: { anchor: '2026-10-12', days: [0, 1, 3, 4], moves: { ['W' + week + 'D' + day]: '2026-10-05' } },
    trainingMaxes: { squat: 200, bench: 180, deadlift: 300, ohp: 120 }, ...options,
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await button(page, 'Start workout').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  return page;
}

function read(page, store = 'activeSessions') {
  return page.evaluate(name => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(name).objectStore(name).get('load-test');
      request.onsuccess = () => { db.close(); resolve(request.result); };
      request.onerror = () => reject(request.error);
    };
  }), store);
}

try {
  browser = await chromium.launch({ args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  {
    const page = await fresh();
    const attempt = '10RM attempt · choose your load';
    const backoff = 'Then 3 × 6 at 70% of Block 1 squat TM · 140 lb · optional AMRAP on the final set';
    await page.getByText(attempt, { exact: true }).first().waitFor();
    await page.getByText(backoff, { exact: true }).waitFor();
    await nav(page, 'Program');
    const workbook = page.locator('section').filter({ has: page.getByText('12-week workbook browser') }).last();
    const card = workbook.locator('article').first();
    assert.match(await card.innerText(), new RegExp(attempt));
    assert.ok((await card.innerText()).includes(backoff));
    const targets = [10, 8, 6, 4, 2, 1, 6, 4, 2, 5, 3, 1];
    for (const [index, target] of targets.entries()) {
      await button(workbook, 'W' + (index + 1)).tap();
      const preview = await card.innerText();
      assert.ok(preview.includes(target + 'RM ' + (target === 1 ? 'test' : 'attempt')));
      assert.equal(preview.includes('optional AMRAP'), target !== 1);
      assert.equal(preview.includes('achieved RM load'), index >= 6 && index <= 10);
      assert.equal(preview.includes('Block 1 squat TM'), index < 5);
      if (process.env.JNT2_EVIDENCE) {
        await card.screenshot({ path: join(process.env.JNT2_EVIDENCE, 'loads-week-' + (index + 1) + '.png') });
      }
    }
    await button(workbook, 'Day 3').tap();
    await workbook.getByText(/½ credit/).waitFor();
    await workbook.getByText(/workbook’s Front Squat/).waitFor();
    await nav(page, 'Today');
    await button(page, 'Start workout').tap();
    const top = slot(page, 'd1-t1-primary');
    const row = slot(page, 'd1-t2c');
    const leg = slot(page, 'd1-t3b');
    await loads(row).first().fill('145');
    await swap(row).selectOption('wide-grip-cable-row');
    await row.getByRole('heading', { name: 'Wide Grip Cable Row' }).waitFor();
    assert.equal(await loads(row).first().inputValue(), '');
    await loads(row).first().fill('75');
    await swap(row).selectOption('');
    await row.getByRole('heading', { name: 'Chest Supported Row' }).waitFor();
    assert.equal(await loads(row).first().inputValue(), '');
    const reverted = (await read(page)).prescriptionSnapshot.exercises.find(e => e.slotId === 'd1-t2c');
    assert.equal(reverted.swappedFrom, undefined);
    assert.equal(reverted.swapReview, undefined);
    await loads(leg).first().fill('95');
    await leg.locator('input[step="1"]').first().fill('14');
    await button(leg, 'Different machine? Start blank').tap();
    await expectValue(loads(leg).first(), '');
    await page.reload();
    assert.equal(await loads(leg).first().inputValue(), '');
    assert.equal(await leg.locator('input[step="1"]').first().inputValue(), '14');
    assert.ok(await button(leg, 'Log set').first().isDisabled());
    await loads(leg).first().fill('45');
    await button(leg, 'Log set').first().tap();
    await button(leg, 'Undo set 1').waitFor();
    assert.deepEqual(await values(loads(leg)), ['45', '45', '45']);

    await swap(top).selectOption('front-squat');
    const tm = top.getByLabel('Front Squat training max', { exact: true });
    await tm.waitFor();
    const fields = loads(top);
    assert.deepEqual(await values(fields), ['', '', '', '']);
    await fields.first().fill('95');
    await fields.nth(1).fill('0');
    await top.locator('input[step="1"]').first().fill('9');
    await tm.fill('200');
    await tm.blur();
    await expectValue(fields.last(), '140');
    assert.deepEqual(await values(fields), ['95', '0', '140', '140']);
    assert.equal(await top.locator('input[step="1"]').first().inputValue(), '9');
    await tm.fill('-5');
    await tm.blur();
    await page.getByText(/Enter a positive training max/).waitFor();
    assert.equal(await tm.inputValue(), '200');
    assert.equal((await read(page, 'profiles')).variationTrainingMaxes['front-squat:1'], 200);
    await fields.nth(2).fill('');
    // Abort the coupled transaction after its profile write. The previous max
    // and all typed fields must stay visible while retry is outstanding.
    const before = await read(page);
    await page.evaluate(() => {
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
    await tm.fill('175');
    await tm.blur();
    await button(page, 'Retry save').waitFor();
    assert.equal(await tm.inputValue(), '200');
    assert.deepEqual(await read(page), before);
    assert.equal((await read(page, 'profiles')).variationTrainingMaxes['front-squat:1'], 200);
    assert.deepEqual(await values(fields), ['95', '0', '', '140']);
    await button(page, 'Retry save').tap();
    await expectValue(fields.last(), '125');
    assert.deepEqual(await values(fields), ['95', '0', '', '125']);
    await button(top, 'Use 125 lb instead').last().tap();
    assert.equal(await fields.nth(2).inputValue(), '125');
    await button(top, 'Log set').first().tap();
    await button(top, 'Undo set 1').waitFor();
    assert.ok(await swap(top).isDisabled());
    assert.ok(await tm.isDisabled());
    const logged = await read(page);
    assert.equal(logged.exercises[0].sets[0].load, 95);
    assert.equal(logged.settingsSnapshot.variationTrainingMaxes['front-squat:1'], 175);
    await page.reload();
    await button(top, 'Undo set 1').tap();
    await page.getByText('Unlogged input', { exact: true }).waitFor();
    await expectValue(fields.first(), '');
    // An explicit zero survives reload and undo without changing the committed load.
    assert.deepEqual(await values(fields), ['', '0', '125', '125']);
    assert.equal((await read(page)).exercises[0].sets[1].load, 125);
    await button(top, 'Use 125 lb instead').tap();
    assert.deepEqual(await values(fields), ['', '125', '125', '125']);
    await fields.first().fill('100');
    await button(top, 'Log set').first().tap();
    await button(top, 'Undo set 1').waitFor();
    assert.deepEqual(await values(fields), ['125', '125', '125']);
    assert.ok(await button(top, 'Log set').first().isEnabled());
    await page.reload();
    await button(top, 'Undo set 1').waitFor();
    assert.deepEqual((await read(page)).exercises[0].sets.map(s => s.load), [100, 125, 125, 125]);
    assert.equal((await read(page)).exercises.find(e => e.slotId === 'd1-t3b').sets[0].load, 45);
    await page.context().close();
    console.log('PASS both previews, 12 weekly snapshots, movement and machine resets, manual edits, max abort and retry, Block 1 undo, offline reload');
  }

  {
    const page = await fresh(1, 1, {
      exerciseSwaps: { 'd1-t1-primary::back-squat': 'front-squat' },
      variationTrainingMaxes: { 'front-squat:1': 200, 'front-squat:2': 220 },
    });
    await nav(page, 'Settings');
    await page.getByText('Preview conversion to kg').tap();
    await page.getByText('Block 1 Front Squat variation · 200 lb → 90 kg').waitFor();
    await page.getByText('Block 2 Front Squat variation · 220 lb → 100 kg').waitFor();
    await page.getByLabel('Weight unit').selectOption('kg');
    await page.getByText('Preview conversion to lb').waitFor();
    assert.deepEqual((await read(page, 'profiles')).variationTrainingMaxes, { 'front-squat:1': 90, 'front-squat:2': 100 });
    await page.reload();
    await page.getByText(/70% of Block 1 Front Squat TM · 62.5 kg/).waitFor();
    await button(page, 'Start workout').tap();
    const top = slot(page, 'd1-t1-primary');
    await loads(top, 2.5).last().waitFor();
    assert.deepEqual(await values(loads(top, 2.5)), ['72.5', '62.5', '62.5', '62.5']);
    await nav(page, 'Settings');
    assert.ok(await page.getByLabel('Weight unit').isDisabled());
    await page.context().close();
    console.log('PASS both variation blocks convert with preview, survive reload and produce independent kilogram loads');
  }

  {
    const page = await fresh(1, 1, { exerciseSwaps: { 'd1-t1-primary::back-squat': 'front-squat' } });
    await button(page, 'Start workout').tap();
    await saved(page);
    await nav(page, 'Program');
    await button(page, 'Reset all').tap();
    await button(page, 'Reset all').waitFor({ state: 'detached' });
    await nav(page, 'Today');
    const top = slot(page, 'd1-t1-primary');
    const tm = top.getByLabel('Front Squat training max', { exact: true });
    await tm.fill('200');
    await tm.blur();
    await expectValue(loads(top).last(), '140');
    assert.equal((await read(page)).exercises[0].exerciseId, 'front-squat');
    assert.deepEqual((await read(page, 'profiles')).exerciseSwaps, {});
    await tm.fill('');
    await tm.blur();
    await expectValue(loads(top).last(), '');
    assert.deepEqual(await values(loads(top)), ['', '', '', '']);
    assert.deepEqual((await read(page)).settingsSnapshot.variationTrainingMaxes, {});
    await page.context().close();
    console.log('PASS editing and clearing a variation max respects a separate reset of future swaps');
  }

  {
    const page = await fresh(7);
    await button(page, 'Start workout').tap();
    const top = slot(page, 'd1-t1-primary');
    await loads(top).first().fill('200');
    await top.locator('input[step="1"]').first().fill('5');
    await loads(top).last().fill('185');
    await button(top, 'Log set').first().tap();
    const choice = top.getByPlaceholder('Back-off load (lb)');
    await choice.fill('155');
    await button(top, 'Use load').tap();
    await choice.waitFor({ state: 'detached' });
    assert.deepEqual(await values(loads(top)), Array(5).fill('155'));
    await page.reload();
    await button(top, 'Undo set 1').waitFor();
    assert.deepEqual((await read(page)).exercises[0].sets.slice(1).map(s => s.load), Array(5).fill(155));
    await page.context().close();
    console.log('PASS missed Block 2 attempt requires an explicit load and applies the decision across all back-offs');
  }

  {
    const page = await fresh(11, 2, {
      exerciseSwaps: { 'd2-t1-primary::bench-press': 'close-grip-bench', 'd2-t2a::close-grip-bench': 'incline-bench' },
    });
    const picker = page.getByLabel('Swap Close Grip Bench');
    assert.equal(await picker.locator('option[value=""]').evaluate(option => option.disabled), true);
    await button(page, 'Start workout').tap();
    await saved(page);
    assert.equal(await slot(page, 'd2-t2a').getByLabel('Swap Close Grip Bench').locator('option[value=""]').evaluate(option => option.disabled), true);
    await page.context().close();
    console.log('PASS an occupied original is unavailable before and during a workout');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
