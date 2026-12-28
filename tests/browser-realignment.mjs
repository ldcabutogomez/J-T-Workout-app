// Run with node tests/browser-realignment.mjs after building the app without a sync backend.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { origin, stopPreview, waitForPreview, assertNoHorizontalClipping } from './browserHelpers.mjs';

register();
const { completeSession, profile } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { slotDate } = await import('../src/engine/schedule.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const schedule = { anchor: '2026-12-14', days: [0, 1, 3, 4], moves: { W2D2: '2026-12-09' } };
const mine = profile({
  id: 'fixture-a', name: 'Rowan', gender: 'female', currentWeek: 4, currentDay: 2, schedule,
  variationTrainingMaxes: { 'front-squat:1': 120.25 }, block2ConfirmedAt: 42, cycleId: 'c2',
  exerciseSwaps: { 'test::slot': 'hip-thrust' }, unlockedBadges: [{ id: 'test', unlockedAt: 43 }],
  lowerAccessories: [{ exerciseId: 'hip-thrust', day: 1, sets: 3, reps: 11, load: 75.5, unit: 'lb', notation: 'barbell_total' }],
});
const other = profile({
  id: 'fixture-b', name: 'Kai', gender: 'male', unit: 'kg', equipmentIncrement: 2.5, schemaVersion: 6,
  schedule: { anchor: '2026-11-30', days: [1, 2, 4, 6], moves: {} },
});
const when = Date.parse('2026-11-18T18:00Z');
const fixture = {
  profiles: [mine, other],
  sessions: [
    { ...completeSession(mine, 1, 1, when), note: 'Keep this note' },
    completeSession({ ...mine, cycleId: 'c1' }, 1, 2, when - 86400000),
    completeSession(other, 1, 1, when),
  ],
  activeSessions: [createWorkoutSession(other, getDayPrescription(1, 2, other), when)],
  runs: [], demoSessions: [],
};

const dir = mkdtempSync(join(tmpdir(), 'jnt-realignment-'));
const launch = async (folder = 'recovery', instant = '2026-11-29T16:00:00Z') => {
  const context = await chromium.launchPersistentContext(join(dir, folder), {
    headless: true, viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'America/New_York',
    args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1', '--disable-background-networking'],
  });
  context.setDefaultTimeout(6000);
  await context.clock.setFixedTime(new Date(instant));
  return context;
};
let context;
let page;
const button = name => page.getByRole('button', { name, exact: true });
const tap = name => button(name).tap();
const diagnostic = async name => {
  if (process.env.JNT2_EVIDENCE) await page.screenshot({ path: join(process.env.JNT2_EVIDENCE, 'recovery-' + name + '.png') });
};
const read = () => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open('JackedAndTan2_LocalDB');
  open.onsuccess = () => {
    const database = open.result;
    const stores = ['profiles', 'sessions', 'activeSessions', 'runs', 'demoSessions'];
    const tx = database.transaction(stores);
    const state = {};
    for (const name of stores) {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => { state[name] = req.result; };
    }
    tx.oncomplete = () => { database.close(); resolve(state); };
    tx.onabort = () => reject(tx.error);
  };
  open.onerror = () => reject(open.error);
}));
const preview = async (undo = false, date) => {
  await tap(undo ? 'Undo realignment' : 'Realign Training Schedule');
  if (date === 'today') {
    await page.getByRole('radio', { name: /Start today/i }).check();
  } else if (date) {
    await page.getByLabel('On a selected date').check();
    await page.getByLabel('Resume date').fill(date);
  }
  assert.equal(await button('Preview changes').isDisabled(), true);
  await page.getByLabel(/I verified/).check();
  await tap('Preview changes');
  await page.getByText(/Local backup verified/).waitFor();
};

const seed = data => page.addInitScript(recordsByStore => {
  if (localStorage.getItem('seeded')) return;
  localStorage.setItem('seeded', 'yes');
  localStorage.setItem('jnt2_locked_profile', 'fixture-a');
  const req = indexedDB.open('JackedAndTan2_LocalDB', 3);
  req.onupgradeneeded = () => {
    for (const [name, records] of Object.entries(recordsByStore)) {
      const keyPath = name === 'profiles' ? 'id' : name === 'activeSessions' ? 'profileId' : name === 'runs' ? 'runId' : 'sessionId';
      const store = req.result.createObjectStore(name, { keyPath });
      for (const item of records) store.put(item);
    }
  };
  req.onsuccess = () => req.result.close();
}, data);

// Reproduce two gaps at the year boundary. Fixture A completed W6D1, W6D2 and W7D1
// before W5D4. Fixture B has three workouts behind them and a far-future anchor.
async function checkFourTrainingDays() {
  const days = [0, 1, 3, 4];
  const a = { ...mine, currentWeek: 6, currentDay: 3,
    schedule: { anchor: '2026-11-30', days, moves: { W5D4: '2026-12-28', W6D3: '2026-12-29', W6D4: '2026-12-31', W7D2: '2027-01-01' } } };
  const b = { ...other, currentWeek: 1, currentDay: 4,
    schedule: { anchor: '2027-02-01', days, moves: { W1D4: '2026-12-28' } } };
  const logged = (lifter, indices) => indices.map((index, i) =>
    completeSession(lifter, Math.floor(index / 4) + 1, index % 4 + 1, Date.parse('2026-11-01T17:00Z') + i * 2 * 86400000));
  const sessions = [...logged(a, [...Array.from({ length: 19 }, (_, i) => i), 20, 21, 24]), ...logged(b, [0, 1, 2])];
  context = await launch('four-days', '2026-12-28T16:00:00Z');
  page = context.pages()[0];
  page.on('dialog', d => d.accept());
  await seed({ ...fixture, profiles: [a, b], sessions, activeSessions: [] });
  await page.addInitScript(() => localStorage.setItem('jnt2_last_backup_at', String(Date.now())));
  await page.goto(origin);
  await button('Start workout').waitFor();
  await tap('Settings');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const original = await read();
  const expected = structuredClone(original);
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'];
  const changeOwner = async name => {
    await tap('Switch who uses this phone');
    await page.getByRole('button', { name: new RegExp(name) }).tap();
    await tap('Settings');
  };

  const visibleWeek = async label => {
    await tap('Program');
    await tap('Edit week schedule');
    const week = page.getByRole('list', { name: 'Week schedule' });
    await week.waitFor();
    const visible = await week.locator('[data-slot]').evaluateAll(items =>
      items.map(item => [item.closest('[data-date]').dataset.date, item.dataset.slot]));
    if (label === 'four-days-0' || label === 'four-days-1') {
      const extra = week.locator('[data-slot]').nth(2);
      assert.match(await extra.innerText(), /Rollover · Military Press/);
      assert.doesNotMatch(await extra.innerText(), /Day 4|D4/);
      assert.match(await week.locator('[data-slot]').nth(4).innerText(), /Day 4 · Military Press/);
      await extra.getByRole('button', { name: /Move rollover/ }).tap();
      await page.getByRole('heading', { name: 'Rollover · Military Press' }).waitFor();
      await tap('Close');
    }
    await week.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await diagnostic(label);
    await tap('Settings');
    return visible;
  };

  for (const [index, slots] of [
    [0, [[8, 1], [7, 2], [5, 4], [6, 3], [6, 4]]],
    [1, [[2, 1], [2, 2], [1, 4], [2, 3], [2, 4]]],
  ]) {
    if (index === 1) await changeOwner(b.name);
    await button('Realign Training Schedule').waitFor();
    const baseline = await visibleWeek('four-days-before-' + index);
    assert.deepEqual(baseline, index === 0
      ? [[dates[0], 'W5D4'], [dates[1], 'W6D3'], [dates[3], 'W6D4'], [dates[4], 'W7D2']]
      : [[dates[0], 'W1D4']]);
    await preview(); // No date selection. Use the default four-day realignment.
    await page.getByText('Proposed date · 2026-12-28').waitFor();
    await page.getByText(/4 regular.*1 rollover.*2 leg days/).waitFor();
    const upcoming = page.getByRole('list', { name: 'Upcoming workouts' });
    const labels = await upcoming.locator('li span').allTextContents();
    assert.deepEqual(labels.map(row => row.split(' · ')[0]),
      slots.map(([week, day], i) => i === 2 ? 'Rollover' : 'W' + week + ' D' + day));
    assert.equal(labels[2], 'Rollover · W' + slots[2][0] + ' · Military Press');
    assert.equal(labels[4], 'W' + slots[4][0] + ' D4 · Military Press');
    await diagnostic('four-day-preview-' + index);
    assert.deepEqual(await read(), expected, 'no changes before confirmation');
    await tap('Confirm realignment');
    await page.getByText(/Schedule saved and verified/).waitFor();
    const updated = await read();
    const { schedule } = updated.profiles[index];
    assert.equal(schedule.autoRollover, true);
    assert.deepEqual(schedule.rollovers, ['W' + slots[2][0] + 'D4']);
    assert.deepEqual(schedule.days, days);
    assert.deepEqual(slots.map(([week, day]) => slotDate(schedule, week, day)), dates);
    Object.assign(expected.profiles[index], { currentWeek: slots[2][0], currentDay: 4, schedule });
    assert.deepEqual(updated, expected, 'only the selected lifter’s position and schedule can change');
    await page.reload();
    await page.getByText('Week ' + slots[0][0] + ' of 12 · Day 1 of 4', { exact: true }).waitFor();
    await page.getByText(/5 planned/).waitFor();
    const visible = await visibleWeek('four-days-' + index);
    assert.deepEqual(visible, slots.map(([w, d], i) => [dates[i], 'W' + w + 'D' + d]));
  }

  // Undo each independently. The other schedule and all original weights, notes and sets must survive.
  for (const index of [1, 0]) {
    if (index === 0) await changeOwner(a.name);
    await preview(true);
    await tap('Confirm undo');
    await page.getByText('Previous schedule restored.').waitFor();
    expected.profiles[index] = original.profiles[index];
    assert.deepEqual(await read(), expected);
  }
  console.log('PASS original 4 days including both legs plus rollover for each lifter, verified history, weights and independent undo');
  // Test an opt-in on a legacy schedule and an explicit move before next Monday.
  await preview();
  await tap('Confirm realignment');
  await page.getByText(/Schedule saved and verified/).waitFor();
  const approved = await read();
  await context.clock.setFixedTime(new Date('2026-12-29T16:00:00Z'));
  await page.reload();
  await button('Start workout').waitFor();
  await tap('Program');
  await tap('Edit week schedule');
  await tap('Move Week 8 Day 1');
  await tap('Roll over to Wednesday · 2027-01-06');
  await page.getByText('Rolled over to 2027-01-06.').waitFor();
  const manual = await read();
  assert.equal(manual.profiles[0].schedule.moves.W8D1, '2027-01-06');
  assert.deepEqual(manual.sessions, approved.sessions);
  await context.clock.setFixedTime(new Date('2027-01-04T16:00:00Z'));
  await page.reload();
  await button('Start workout').waitFor();
  assert.deepEqual(await visibleWeek('rollover-week-2'), [
    ['2027-01-04','W9D1'], ['2027-01-05','W8D2'], ['2027-01-06','W8D1'],
    ['2027-01-07','W7D3'], ['2027-01-08','W7D4'],
  ]);
  await context.clock.setFixedTime(new Date('2027-01-11T16:00:00Z'));
  await page.reload();
  await button('Start workout').waitFor();
  const carried = await visibleWeek('rollover-week-3');
  assert.deepEqual(carried[2], ['2027-01-13','W7D2']);
  assert.equal(carried.length, 5);
  assert.deepEqual(await read(), manual, 'automatic rollover projects the calendar without rewriting saved rows');
  console.log('PASS manual and automatic rollover across Monday boundaries with the original four days intact');
  await context.clock.setFixedTime(new Date('2027-01-13T16:00:00Z'));
  await page.reload();
  await page.getByText('Week 7 of 12 · Rollover', { exact: true }).waitFor();
  await page.getByText('Rollover · Bench Press', { exact: true }).waitFor();
  await tap('Start workout');
  await page.getByRole('heading', { name: 'Week 7 · Rollover' }).waitFor();
  const active = (await read()).activeSessions.find(s => s.profileId === a.id);
  assert.ok(active.rollover);
  assert.deepEqual([active.week, active.day], [7, 2]);
  await page.reload();
  await page.getByRole('heading', { name: 'Week 7 · Rollover' }).waitFor();
  console.log('PASS rollover labels omit day numbers through preview, calendar, Move, Today, start and reload with original workbook slot preserved');
}

try {
  await waitForPreview();
  context = await launch();
  page = context.pages()[0];
  await seed(fixture);
  await page.goto(origin);
  await tap('Settings');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const before = await read();
  assert.equal(before.profiles[0].schemaVersion, undefined);
  await preview(false, '2026-12-01');
  await page.getByText('Proposed date · 2026-12-01').waitFor();
  await tap('Cancel');
  assert.deepEqual(await read(), before);
  console.log('PASS selected-date preview, v3 upgrade and cancellation');
  await preview(false, 'today');
  await page.getByText('Proposed date · 2026-11-29').waitFor();
  await diagnostic('preview');
  for (const [width, height] of [[320, 640], [844, 390], [1366, 900], [683, 450]]) {
    await page.setViewportSize({ width, height });
    await assertNoHorizontalClipping(page, String(width));
    assert.ok(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // A confirmation cannot outlive a change in local day or device owner.
  await page.evaluate(() => localStorage.setItem('jnt2_locked_profile', 'fixture-b'));
  await tap('Confirm realignment');
  await page.getByText(/Confirm who uses this phone/).waitFor();
  assert.deepEqual(await read(), before);
  await page.evaluate(() => localStorage.setItem('jnt2_locked_profile', 'fixture-a'));
  await context.clock.setFixedTime(new Date('2026-11-30T16:00:00Z'));
  await tap('Confirm realignment');
  await page.getByText(/calendar changed/).waitFor();
  assert.deepEqual(await read(), before);
  await context.clock.setFixedTime(new Date('2026-11-29T16:00:00Z'));
  // Another window might have overwritten the verified preview or started a draft.
  const mutate = action => page.evaluate(action => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const database = open.result;
      const tx = database.transaction(['scheduleRecovery', 'activeSessions'], 'readwrite');
      const store = tx.objectStore('scheduleRecovery');
      const drafts = tx.objectStore('activeSessions');
      if (action === 'tamper') {
        const key = ['preview', 'fixture-a'];
        const query = store.get(key);
        query.onsuccess = () => {
          const copy = query.result;
          copy.profile.trainingMaxes.squat++;
          store.put(copy, key);
        };
      } else if (action === 'start') {
        const query = drafts.get('fixture-b');
        query.onsuccess = () => drafts.put({ ...query.result, profileId: 'fixture-a', sessionId: 'test-only' });
      } else drafts.delete('fixture-a');
      tx.oncomplete = () => { database.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), action);
  await mutate('start');
  await tap('Confirm realignment');
  await page.getByText(/draft has been kept/).waitFor();
  assert.equal((await read()).activeSessions.length, 2);
  await mutate('end');
  await mutate('tamper');
  await tap('Confirm realignment');
  await page.getByText(/calendar changed/).waitFor();
  assert.deepEqual(await read(), before);
  await tap('Cancel');
  await preview(false, 'today');
  console.log('PASS stale owner, midnight, concurrent draft and tampered preview refusal');
  // Inject a different load into the actual write. The readback check must abort the transaction.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (row, ...args) {
      if (this.name === 'profiles') {
        IDBObjectStore.prototype.put = original;
        return original.call(this, { ...row, trainingMaxes: { ...row.trainingMaxes, squat: 0 } }, ...args);
      }
      return original.call(this, row, ...args);
    };
  });
  await tap('Confirm realignment');
  await page.getByText(/rolled back/).waitFor();
  assert.equal(await page.getByText(/Schedule saved/).count(), 0);
  assert.deepEqual(await read(), before);
  await diagnostic('rollback');
  console.log('PASS rollback on weight mismatch and narrow, landscape, desktop and reflow viewport checks');

  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (row, ...args) {
      const request = original.call(this, row, ...args);
      if (this.name === 'profiles') {
        IDBObjectStore.prototype.put = original;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
  await tap('Confirm realignment');
  await page.getByText(/Local storage could not save/).waitFor();
  assert.deepEqual(await read(), before);
  console.log('PASS IndexedDB abort leaves raw records intact');
  await tap('Confirm realignment');
  await page.getByText(/Schedule saved and verified/).waitFor();
  const after = await read();
  const changed = after.profiles[0];
  assert.equal(changed.currentWeek, 1);
  assert.equal(changed.currentDay, 2);
  assert.deepEqual([[1, 2], [1, 3], [1, 4], [2, 1], [2, 2]].map(([week, day]) => slotDate(changed.schedule, week, day)),
    ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-03', '2026-12-04']);
  const expected = structuredClone(before);
  Object.assign(expected.profiles[0], { currentWeek: 1, currentDay: 2, schedule: changed.schedule });
  assert.deepEqual(after, expected);
  await tap('Today');
  await page.getByText(/Week 1 of 12 · Day 2 of 4/).waitFor();
  await diagnostic('today');
  await tap('Program');
  await page.getByText(/Program week 1/).first().waitFor();
  await diagnostic('program');
  await context.close();

  context = await launch();
  page = context.pages()[0];
  await context.setOffline(true);
  await page.goto(origin);
  await page.getByText(/Week 1 of 12 · Day 2 of 4/).waitFor();
  assert.deepEqual(await read(), after);
  await tap('Settings');
  const download = page.waitForEvent('download');
  await tap('Export');
  const saved = await download;
  const exported = await saved.path();
  const undoImport = button('Undo last replace-all import');
  page.on('dialog', d => d.accept());
  const importExported = async () => {
    await page.locator('input[accept*="json"]').setInputFiles(exported);
    await page.getByText(/Imported 2 profiles/).waitFor();
  };

  // Replacing even identical records must retire the old schedule undo.
  await button('Undo realignment').waitFor();
  await importExported();
  await button('Undo realignment').waitFor({ state: 'detached' });
  await undoImport.tap();
  await page.getByText('Previous local workouts and settings restored.').waitFor();
  await undoImport.waitFor({ state: 'detached' });
  assert.deepEqual(await read(), after);
  await preview(true);
  await tap('Confirm undo');
  await page.getByText('Previous schedule restored.').waitFor();
  assert.deepEqual(await read(), before);
  console.log('PASS identical backup retires schedule undo, undoing the import restores that option and both undos restore exact rows');
  console.log('PASS offline correction, exact preserved rows across browser restart, Today, Program and durable undo');

  await importExported();
  const restored = await read();
  assert.deepEqual(restored.profiles[0].schedule, changed.schedule);
  assert.deepEqual(restored.profiles[0].lowerAccessories, mine.lowerAccessories);
  assert.deepEqual(restored.sessions, JSON.parse(JSON.stringify(after.sessions)));
  assert.equal(await button('Undo realignment').count(), 0);
  await tap('Switch who uses this phone');
  await page.getByRole('button', { name: /Kai/ }).tap();
  await page.getByText('Workout in progress').waitFor();
  await tap('Settings');
  assert.equal(await button('Realign Training Schedule').isDisabled(), true);
  assert.deepEqual((await read()).activeSessions, restored.activeSessions);
  console.log('PASS backup restore, partner isolation and active draft guard');
  await context.close();
  await checkFourTrainingDays();
} catch (error) {
  if (page && !page.isClosed()) {
    console.warn(await page.getByRole('alert').allTextContents());
    await diagnostic('failure');
  }
  throw error;
} finally {
  await context?.close();
  await stopPreview();
  rmSync(dir, { recursive: true, force: true });
}
