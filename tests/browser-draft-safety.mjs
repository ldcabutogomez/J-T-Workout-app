// Run against a no-sync production build with node tests/browser-draft-safety.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const errors = [];
let browser;

const button = (page, name) => page.getByRole('button', { name, exact: true });
const tap = (page, name) => button(page, name).tap();
const logs = page => button(page, 'Log set');
const working = page => page.getByText('Workout in progress').waitFor();
const saved = page => page.getByText('Saved on this device', { exact: true }).waitFor();
const conflict = page => page.getByRole('alertdialog', { name: 'Workout changed in another tab' }).waitFor();
const firstSets = state => state.activeSessions[0].exercises[0].sets;
const completed = state => firstSets(state).map(set => set.completed);

async function capture(page, name) {
  if (process.env.JNT2_EVIDENCE) await page.screenshot({ path: join(process.env.JNT2_EVIDENCE, 'browser-draft-' + name + '.png') });
}

async function fresh(fallback = false) {
  const context = await browser.newContext({
    hasTouch: true, viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(6000);
  // All writes, even successive changes in two windows, have identical wall-clock times.
  await context.clock.setFixedTime(new Date('2026-10-05T15:00Z'));
  await context.addInitScript(fallback => {
    if (location.protocol !== 'http:') return;
    if (fallback) Object.defineProperty(window, 'indexedDB', { value: undefined });
    if (localStorage.getItem('jnt2_locked_profile')) return;
    const lifter = {
      id: 'test-a', name: 'Rowan', gender: 'female', unit: 'lb', equipmentIncrement: 5, barbellWeight: 45,
      tone: 'minimal', currentWeek: 1, currentDay: 1, schedule: { anchor: '2026-10-05', days: [0, 1, 3, 4], moves: {} },
      trainingMaxes: { squat: 200, bench: 180, deadlift: 300, ohp: 120, front_squat: 160 },
    };
    localStorage.setItem('jnt2_locked_profile', lifter.id);
    if (fallback) {
      localStorage.setItem('jnt2_profiles', JSON.stringify([lifter]));
      return;
    }
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(lifter);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' });
      open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, fallback);
  context.on('page', page => {
    page.on('dialog', dialog => dialog.accept());
    page.on('pageerror', error => errors.push(error.message));
  });
  const page = await context.newPage();
  await page.goto(origin);
  await button(page, 'Start workout').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  return page;
}

async function secondTab(page, active = true) {
  const tab = await page.context().newPage();
  await tab.goto(origin);
  if (active) await working(tab);
  else await button(tab, 'Start workout').waitFor();
  return tab;
}

// Read through a separate database connection. The assertions never rely on the UI's own cache.
function read(page) {
  return page.evaluate(async () => {
    const stores = ['profiles', 'sessions', 'activeSessions'];
    if (!window.indexedDB) return Object.fromEntries(stores.map(s => [s, JSON.parse(localStorage.getItem('jnt2_' + s) ?? '[]')]));
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('JackedAndTan2_LocalDB');
      open.onsuccess = () => {
        const tx = open.result.transaction(stores);
        const rows = {};
        for (const name of stores) {
          const get = tx.objectStore(name).getAll();
          get.onsuccess = () => { rows[name] = get.result; };
        }
        tx.oncomplete = () => { open.result.close(); resolve(rows); };
        tx.onabort = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
  });
}

// Change only the next write. An IndexedDB request may succeed and its transaction still abort.
async function intercept(page, fault, store = 'activeSessions', method = 'put') {
  await page.evaluate(({ fault, store, method }) => {
    window.faultSeen = false;
    if (!window.indexedDB) {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key !== 'jnt2_' + store) return write.call(this, key, value);
        Storage.prototype.setItem = write;
        window.faultSeen = true;
        throw new DOMException('Synthetic quota fault', 'QuotaExceededError');
      };
      return;
    }
    const original = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      if (this.name !== store) return original.apply(this, args);
      IDBObjectStore.prototype[method] = original;
      if (fault === 'quota') {
        window.faultSeen = true;
        throw new DOMException('Synthetic quota fault', 'QuotaExceededError');
      }
      const req = original.apply(this, args);
      req.addEventListener('success', () => {
        window.faultSeen = true;
        if (fault === 'abort') this.transaction.abort();
        else {
          // Keep this transaction alive until the test inspects the pending state.
          window.hold = true;
          const keep = () => { if (window.hold) this.get('test-a').onsuccess = keep; };
          keep();
        }
      });
      return req;
    };
  }, { fault, store, method });
}

async function start(page) {
  await tap(page, 'Start workout');
  await working(page);
}

async function moveSheet(page) {
  await tap(page, 'Program');
  await tap(page, 'Edit week schedule');
  await tap(page, 'Move Week 1 Day 2');
  await page.getByRole('dialog', { name: 'Move workout' }).waitFor();
}

async function assertProgress(page, count) {
  assert.equal(await page.locator('[aria-label="Sets completed"]').getAttribute('aria-valuenow'), String(count));
  assert.equal(await page.locator('button[aria-label^="Undo set"]').count(), count);
}

async function failed(page, before) {
  await page.getByRole('alertdialog', { name: 'Workout not saved' }).waitFor();
  await button(page, 'Retry save').waitFor();
  assert.ok(await page.evaluate(() => window.faultSeen));
  assert.equal(await page.getByText('Saved on this device', { exact: true }).count(), 0);
  assert.deepEqual(await read(page), before);
}

async function reloadAndCheck(page, before) {
  await page.reload();
  await working(page);
  assert.deepEqual(await read(page), before);
  await assertProgress(page, completed(before).filter(Boolean).length);
}

try {
  browser = await chromium.launch({ args: [
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--proxy-server=http://127.0.0.1:1',
    '--proxy-bypass-list=127.0.0.1', '--disable-background-networking',
  ] });

  {
    const page = await fresh();
    await start(page);
    await page.context().setOffline(true);
    await intercept(page, 'hold');
    // Three taps in a single task. The duplicate must not log twice or interrupt the second distinct set.
    await logs(page).evaluateAll(([a, b]) => { a.click(); a.click(); b.click(); });
    await page.waitForFunction(() => window.hold);
    try {
      await page.getByText('Saving…', { exact: true }).waitFor();
      await assertProgress(page, 0);
      await capture(page, 'saving');
      assert.equal(await page.getByText('Saved on this device', { exact: true }).count(), 0);
    } finally {
      await page.evaluate(() => { window.hold = false; });
    }
    await button(page, 'Undo set 2').waitFor();
    await saved(page);
    const both = await read(page);
    assert.deepEqual(completed(both), [true, true, false, false]);
    await reloadAndCheck(page, both);
    await intercept(page, 'abort');
    await tap(page, 'Undo set 2');
    await failed(page, both);
    await assertProgress(page, 2);
    await tap(page, 'Retry save');
    await saved(page);
    const undone = await read(page);
    assert.deepEqual(completed(undone), [true, false, false, false]);
    await reloadAndCheck(page, undone);
    await page.context().close();
    console.log('PASS delayed commit, duplicate tap, queued sets, interrupted undo and offline reload');
  }

  {
    const page = await fresh();
    await start(page);
    const blank = await read(page);
    await intercept(page, 'abort');
    await logs(page).evaluateAll(([a, b]) => { a.click(); b.click(); });
    await failed(page, blank);
    await assertProgress(page, 0);
    assert.equal(await page.getByRole('alertdialog').getByRole('listitem').count(), 2);
    await tap(page, 'Retry save');
    await button(page, 'Undo set 2').waitFor();
    const both = await read(page);
    assert.deepEqual(completed(both), [true, true, false, false]);
    await reloadAndCheck(page, both);
    // Tapping Finish blurs the note. Completion must wait for that save.
    await page.getByText('Add workout note').tap();
    await page.getByLabel('Workout note', { exact: true }).fill('Last edit before finish');
    await intercept(page, 'hold');
    await tap(page, 'Finish');
    await page.waitForFunction(() => window.hold);
    try {
      assert.equal(await page.getByRole('dialog', { name: 'Workout summary' }).count(), 0);
    } finally {
      await page.evaluate(() => { window.hold = false; });
    }
    await page.getByRole('dialog', { name: 'Workout summary' }).waitFor();
    const done = await read(page);
    assert.equal(done.sessions[0].note, 'Last edit before finish');
    assert.equal(done.activeSessions.length, 0);
    await page.context().close();
    console.log('PASS two queued edits through abort and retry, final note flushed before completion');
  }

  for (const fallback of [false, true]) {
    const page = await fresh(fallback);
    await start(page);
    const blank = await read(page);
    await logs(page).first().locator('../..').locator('input').first().fill('175');
    await intercept(page, 'quota');
    await logs(page).first().tap();
    await failed(page, blank);
    if (!fallback) await capture(page, 'quota');
    await page.getByRole('alertdialog').getByText(/10 reps @ 175 lb/).waitFor();
    await page.keyboard.press('Escape');
    await button(page, 'Retry save').waitFor();
    await assertProgress(page, 0);
    if (!fallback) {
      await intercept(page, 'abort');
      await tap(page, 'Retry save');
      await page.waitForFunction(() => window.faultSeen);
      await failed(page, blank);
      await assertProgress(page, 0);
    }
    await tap(page, 'Retry save');
    await page.getByText('10 reps @ 175 lb').waitFor();
    await saved(page);
    if (!fallback) await capture(page, 'saved');
    const one = await read(page);
    assert.equal(firstSets(one)[0].load, 175);
    await reloadAndCheck(page, one);

    const other = await secondTab(page);
    await logs(page).first().tap();
    await button(page, 'Undo set 2').waitFor();
    const two = await read(page);
    assert.deepEqual(completed(two), [true, true, false, false]);
    await logs(other).nth(1).tap();
    await conflict(other);
    if (!fallback) await capture(other, 'conflict');
    assert.deepEqual(await read(other), two);
    await tap(other, 'Reload saved workout');
    await button(other, 'Undo set 2').waitFor();
    await assertProgress(other, 2);
    await other.close();
    await moveSheet(page);
    assert.equal(await button(page, 'Skip workout').isDisabled(), true);
    if (!fallback) await capture(page, 'skip');
    await reloadAndCheck(page, two);

    // The swap writes the profile first and draft last. Fail the second write.
    const toast = page.getByText('Swapped to Bulgarian Split Squat', { exact: true });
    await intercept(page, fallback ? 'quota' : 'abort');
    await page.getByLabel('Swap Single Leg Press').selectOption('bulgarian-split-squat');
    await failed(page, two);
    assert.equal(await toast.count(), 0, 'a failed coupled write must not report success');
    assert.equal(await page.getByRole('heading', { name: 'Bulgarian Split Squat', includeHidden: true }).count(), 0);
    await tap(page, 'Retry save');
    await toast.waitFor();
    const swapped = await read(page);
    assert.deepEqual(Object.values(swapped.profiles[0].exerciseSwaps), ['bulgarian-split-squat']);
    assert.equal(swapped.activeSessions[0].exercises[2].exerciseId, 'bulgarian-split-squat');
    assert.deepEqual(firstSets(swapped), firstSets(two));
    await reloadAndCheck(page, swapped);
    await page.getByRole('heading', { name: 'Bulgarian Split Squat' }).waitFor();
    await page.context().close();
    console.log('PASS quota recovery, stale write refusal, conflict refresh, blocked skip and atomic swap retry in ' + (fallback ? 'localStorage' : 'IndexedDB'));
  }

  {
    const page = await fresh();
    await start(page);
    const winning = await secondTab(page);
    const blank = await read(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await intercept(page, 'quota');
    await logs(page).nth(1).tap();
    await failed(page, blank);
    const dialog = page.getByRole('alertdialog');
    const fits = () => dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth);
    assert.ok(await fits(), 'failure fits the narrow phone');
    await logs(winning).first().tap();
    await button(winning, 'Undo set 1').waitFor();
    const winner = await read(winning);
    await tap(page, 'Retry save');
    await conflict(page);
    assert.equal(await button(page, 'Retry save').count(), 0);
    assert.deepEqual(await read(page), winner, 'a retry cannot overwrite another window’s newer set');
    await page.setViewportSize({ width: 844, height: 390 });
    assert.ok(await fits(), 'conflict fits in landscape');
    await tap(page, 'Reload saved workout');
    await button(page, 'Undo set 1').waitFor();
    await assertProgress(page, 1);
    await page.context().close();
    console.log('PASS transient failure becoming a stale retry, narrow and landscape error controls');
  }

  {
    const page = await fresh();
    const idle = await secondTab(page, false);
    const calendar = await secondTab(page, false);
    await moveSheet(calendar);
    await start(page);
    const discard = await secondTab(page);
    const finish = await secondTab(page);
    await logs(page).first().tap();
    await button(page, 'Undo set 1').waitFor();
    const one = await read(page);
    // These windows rendered before the edit. Exercise the database guards, independently of disabled controls.
    for (const [stale, action] of [[calendar, 'Skip workout'], [discard, 'Discard draft'], [finish, 'Finish']]) {
      await tap(stale, action);
      await conflict(stale);
      assert.deepEqual(await read(page), one, action);
      await stale.close();
    }
    const late = await secondTab(page);
    await intercept(page, 'abort', 'sessions');
    await tap(page, 'Finish');
    await failed(page, one);
    assert.equal(await page.getByRole('dialog', { name: 'Workout summary' }).count(), 0);
    await tap(page, 'Retry save');
    await page.getByRole('dialog', { name: 'Workout summary' }).waitFor();
    const done = await read(page);
    assert.equal(done.sessions.length, 1);
    assert.equal(done.sessions[0].sessionId, one.activeSessions[0].sessionId);
    assert.deepEqual(done.sessions[0].exercises, one.activeSessions[0].exercises);
    assert.equal(done.profiles[0].currentDay, 2);
    assert.equal(done.activeSessions.length, 0);
    await logs(late).first().tap();
    await conflict(late);
    // This idle tab saw no draft. A later timestamp forces a different session ID for the already finished day.
    await page.context().clock.setFixedTime(new Date('2026-10-05T15:03Z'));
    await tap(idle, 'Start workout');
    await conflict(idle);
    assert.deepEqual(await read(idle), done, 'a stale start cannot reopen the previous slot');
    await page.reload();
    await button(page, 'Start workout').waitFor();
    assert.deepEqual(await read(page), done, 'a stale writer cannot resurrect a finished workout');
    await page.context().close();
    console.log('PASS cross-tab stale start, skip, discard, finish and resurrection guards, aborted completion and retry');
  }

  {
    const page = await fresh();
    await start(page);
    await logs(page).first().tap();
    await button(page, 'Undo set 1').waitFor();
    const one = await read(page);
    await intercept(page, 'abort', 'activeSessions', 'delete');
    await tap(page, 'Discard draft');
    await failed(page, one);
    await tap(page, 'Retry save');
    await button(page, 'Start workout').waitFor();
    const empty = await read(page);
    assert.deepEqual(empty, { ...one, activeSessions: [] });
    await moveSheet(page);
    await intercept(page, 'abort', 'sessions');
    await tap(page, 'Skip workout');
    await failed(page, empty);
    await tap(page, 'Retry save');
    await page.getByText('Skipped workout recorded.').waitFor();
    const skipped = await read(page);
    assert.deepEqual(skipped.sessions.map(s => [s.status, s.day]), [['skipped', 2]]);
    assert.equal(skipped.profiles[0].currentDay, 1, 'Day 1 is still due');
    await page.context().close();
    console.log('PASS interrupted discard, retry, interrupted calendar skip and skip without a draft');
  }

  {
    const page = await fresh();
    await start(page);
    const before = await read(page);
    await moveSheet(page);
    await intercept(page, 'abort', 'profiles');
    await page.getByRole('radio', { name: /Wed/ }).click();
    await page.getByText(/Profile save failed/).waitFor();
    assert.ok(await page.evaluate(() => window.faultSeen));
    assert.equal(await page.locator('[data-keep-active][aria-live]').innerText(), '');
    assert.deepEqual(await read(page), before, 'a failed calendar move must keep both the plan and the draft');
    await page.context().clock.setFixedTime(new Date('2026-10-21T15:00Z'));
    await page.reload();
    await working(page);
    await tap(page, 'Program');
    await intercept(page, 'abort', 'profiles');
    await tap(page, 'Move plan to this week');
    await page.getByText(/Profile save failed/).waitFor();
    assert.ok(await page.evaluate(() => window.faultSeen));
    assert.equal(await page.getByText('Plan moved to this week.').count(), 0);
    assert.deepEqual(await read(page), before);
    await reloadAndCheck(page, before);
    await page.context().close();
    console.log('PASS failed calendar move and catch-up preserve the active workout without success messages');
  }

  {
    const page = await fresh();
    await start(page);
    const note = page.getByLabel('Workout note', { exact: true });
    await page.getByText('Add workout note').tap();
    await note.fill('First version');
    await intercept(page, 'hold');
    await note.blur();
    await page.waitForFunction(() => window.hold);
    try {
      await note.fill('More recent note');
      assert.equal(await page.getByText('Workout note (saved)').count(), 0);
    } finally {
      await page.evaluate(() => { window.hold = false; });
    }
    await page.getByText('Unsaved note', { exact: true }).waitFor();
    assert.equal(await note.inputValue(), 'More recent note', 'an earlier commit must not replace newer typing');
    assert.equal((await read(page)).activeSessions[0].note, 'First version');
    await note.blur();
    await page.getByText('Workout note (saved)').waitFor();
    const updated = await read(page);
    assert.equal(updated.activeSessions[0].note, 'More recent note');
    await reloadAndCheck(page, updated);
    await intercept(page, 'abort');
    await note.fill('Retained after an interrupted save');
    await note.blur();
    await failed(page, updated);
    assert.equal(await note.inputValue(), 'Retained after an interrupted save');
    await tap(page, 'Retry save');
    await saved(page);
    assert.equal((await read(page)).activeSessions[0].note, 'Retained after an interrupted save');
    await page.context().close();
    console.log('PASS delayed note saves, newer typing, interrupted note write and retry');
  }

  {
    // Reopen offline after every acknowledged set, including those in collapsed exercise cards.
    const page = await fresh();
    await start(page);
    await page.context().setOffline(true);
    for (let count = 1; count <= 32; count++) {
      const log = logs(page).first();
      const inputs = log.locator('../..').locator('input');
      if (!await inputs.nth(0).inputValue()) await inputs.nth(0).fill('45');
      if (!await inputs.nth(1).inputValue()) await inputs.nth(1).fill('7');
      const values = await inputs.evaluateAll(fields => fields.map(field => Number(field.value)));
      const original = await log.elementHandle();
      await log.evaluate(button => button.click());
      await original.waitForElementState('hidden');
      await original.dispose();
      await saved(page);
      const before = await read(page);
      const entries = before.activeSessions[0].exercises.flatMap(exercise => exercise.sets).filter(set => set.completed);
      assert.equal(entries.length, count);
      assert.deepEqual([entries.at(-1).load, entries.at(-1).actualReps], values);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await working(page);
      assert.equal(await page.locator('[aria-label="Sets completed"]').getAttribute('aria-valuenow'), String(count));
      assert.deepEqual(await read(page), before);
    }

    // A synchronous throw after scheduling a replace-all clear must abort the whole transaction.
    const full = await read(page);
    await tap(page, 'Settings');
    const [file] = await Promise.all([page.waitForEvent('download'), tap(page, 'Export')]);
    await intercept(page, 'quota');
    await page.locator('input[accept*="json"]').setInputFiles(await file.path());
    await page.getByRole('alert').filter({ hasText: /Synthetic quota fault/ }).waitFor();
    assert.ok(await page.evaluate(() => window.faultSeen));
    await page.reload();
    await working(page);
    assert.deepEqual(await read(page), full);
    await tap(page, 'Finish');
    await page.getByRole('dialog', { name: 'Workout summary' }).waitFor();
    const finished = await read(page);
    assert.equal(finished.activeSessions.length, 0);
    assert.equal(finished.sessions.length, 1);
    assert.equal(finished.sessions[0].status, 'completed');
    assert.deepEqual(finished.sessions[0].exercises, full.activeSessions[0].exercises);
    await page.reload();
    await button(page, 'Start workout').waitFor();
    assert.deepEqual(await read(page), finished);
    await page.context().close();
    console.log('PASS all 32 offline set reloads, quota during replace-all, and exact completed workout after reload');
  }

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
