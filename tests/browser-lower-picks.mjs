// Run after a no-sync production build. Fresh synthetic profiles, loopback assets and offline actions only.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({
  configFile: false, build: { outDir: process.env.JNT2_TEST_DIST ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const errors = [];
let browser;
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const nav = (p, name) => button(p.getByRole('navigation', { name: 'Primary navigation' }), name).tap();
const shortcuts = p => p.getByRole('group', { name: 'Optional lower-body exercises' });
const sheet = p => p.getByRole('dialog', { name: 'Customize Workout' });
const slot = (p, id) => p.locator('[data-date="' + id + '"]');
const picker = 'select[aria-label^="Swap "]';
const movements = ['hip-thrust', 'romanian-deadlift'];

async function fresh(week, day) {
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
    id: 'quick-test', name: 'Taylor', gender: 'female', unit: 'lb', equipmentIncrement: 5, barbellWeight: 45,
    tone: 'minimal', currentWeek: week, currentDay: day,
    schedule: { anchor: '2026-10-12', days: [0, 1, 3, 4], moves: { ['W' + week + 'D' + day]: '2026-10-05' } },
    trainingMaxes: { squat: 200, bench: 180, deadlift: 300, ohp: 120 },
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await button(page, 'Start workout').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  return page;
}

function draft(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('activeSessions').objectStore('activeSessions').get('quick-test');
      request.onsuccess = () => { db.close(); resolve(request.result); };
      request.onerror = () => reject(request.error);
    };
  }));
}

async function capture(page, name) {
  if (process.env.JNT2_EVIDENCE) await page.screenshot({ path: join(process.env.JNT2_EVIDENCE, 'lower-' + name + '.png') });
}

async function checkShortcuts(page) {
  const group = shortcuts(page);
  assert.ok(await button(group, /Add Hip Thrust/).isEnabled());
  assert.ok(await button(group, /Add RDL/).isEnabled());
  assert.ok(await button(group, 'Customize Workout').isEnabled());
  assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
}

async function checkPickers(page, label) {
  const options = await page.locator(picker).evaluateAll((menus, ids) => menus.map(menu =>
    ids.every(id => [...menu.options].filter(option => !option.disabled && option.value === id).length === 1)), movements);
  assert.ok(options.length > 0 && options.every(Boolean), label + ' must offer both movements in every work and test picker');
  return options.length;
}

async function openChoice(page, id) {
  await button(shortcuts(page), id === 'hip-thrust' ? /Add Hip Thrust/ : /Add RDL/).tap();
  const dialog = sheet(page);
  const choice = button(dialog, id === 'hip-thrust' ? 'Hip Thrust' : 'Romanian Deadlift');
  assert.equal(await choice.getAttribute('aria-expanded'), 'true');
  await dialog.getByLabel('Equipment').waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await dialog.getByLabel('Load (lb)').inputValue(), '', 'no unrelated starting load');
  return dialog;
}

try {
  browser = await chromium.launch({ args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  {
    const page = await fresh(1, 1);
    await nav(page, 'Program');
    const workbook = page.locator('section').filter({ has: page.getByText('12-week workbook browser') }).last();
    for (let week = 1; week <= 12; week++) {
      await button(workbook, 'W' + week).tap();
      for (const day of [1, 3]) {
        await button(workbook, 'Day ' + day).tap();
        await checkShortcuts(page);
      }
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await button(workbook, 'W12').scrollIntoViewIfNeeded();
    await shortcuts(page).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await capture(page, 'program-w12d3');
    const dialog = await openChoice(page, 'romanian-deadlift');
    await dialog.getByLabel('Equipment').selectOption('per_dumbbell');
    await dialog.getByLabel('Load (lb)').fill('22.5');
    await button(dialog, 'Add & start Week 12 · Day 3').tap();
    await button(dialog, 'Done').tap();
    const saved = await draft(page);
    assert.deepEqual([saved.week, saved.day], [12, 3]);
    assert.equal(saved.exercises.at(-1).exerciseId, 'romanian-deadlift');
    assert.equal(saved.exercises.at(-1).sets[0].load, 22.5);
    assert.equal(saved.exercises.at(-1).loadNotation, 'per_dumbbell');
    await button(workbook, 'Day 1').tap();
    assert.ok(await button(shortcuts(page), /Add Hip Thrust/).isDisabled());
    assert.deepEqual(await draft(page), saved);
    await nav(page, 'Today');
    await slot(page, 'extra-romanian-deadlift').waitFor();
    await page.context().close();
    console.log('PASS Program shows both shortcuts across all 24 lower days, starts W12D3 with the selected equipment and protects an unrelated draft');
  }

  let workSlots = 0;
  for (let week = 1; week <= 12; week++) for (const day of [1, 3]) {
    const page = await fresh(week, day);
    const label = 'W' + week + 'D' + day;
    await checkShortcuts(page);
    const previewCount = await checkPickers(page, label + ' preview');
    await button(page, 'Start workout').tap();
    await page.getByText('Workout in progress').waitFor();
    const saved = await draft(page);
    assert.deepEqual([saved.week, saved.day], [week, day]);
    assert.equal(saved.exercises.some(e => e.isExtra), false);
    assert.equal(previewCount, saved.exercises.filter(e => e.sets.length).length, label + ' work slots');
    assert.equal(await checkPickers(page, label + ' active'), previewCount);
    await checkShortcuts(page);
    workSlots += previewCount;
    await page.context().close();
  }
  console.log('PASS both direct adds and swap choices before and during all 24 lower workouts, ' + workSlots + ' programmed slots');

  {
    const page = await fresh(6, 1);
    await page.setViewportSize({ width: 320, height: 640 });
    await shortcuts(page).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await capture(page, 'today-w6d1');
    const dialog = await openChoice(page, 'hip-thrust');
    await capture(page, 'hip-thrust');
    await dialog.getByLabel('Equipment').selectOption('machine_stack');
    await dialog.getByLabel('Load (lb)').fill('85');
    await button(dialog, 'Add & start workout').tap();
    await button(dialog, 'Done').tap();
    await openChoice(page, 'romanian-deadlift');
    await dialog.getByLabel('Load (lb)').fill('125');
    await button(dialog, 'Add to workout').tap();
    await button(dialog, 'Done').tap();
    const saved = await draft(page);
    assert.deepEqual(saved.exercises.filter(e => e.isExtra).map(e => [e.exerciseId, e.sets[0].load]),
      [['hip-thrust', 85], ['romanian-deadlift', 125]]);
    await page.reload();
    await slot(page, 'extra-hip-thrust').waitFor();
    assert.deepEqual(await draft(page), saved);
    await button(shortcuts(page), /Hip Thrust/).tap();
    await button(dialog, 'Update accessory').waitFor();
    await button(dialog, 'Close without changes').tap();
    assert.deepEqual(await draft(page), saved);
    await page.context().close();
    console.log('PASS direct additions on a test day, simultaneous equipment choices and offline reload at 320px');
  }

  {
    const page = await fresh(1, 1);
    await page.getByLabel('Swap Chest Supported Row').selectOption('hip-thrust');
    await page.getByText('Hip Thrust', { exact: true }).first().waitFor();
    await button(page, 'Start workout').tap();
    const row = slot(page, 'd1-t2c');
    await row.getByRole('heading', { name: 'Hip Thrust', exact: true }).waitFor();
    await button(shortcuts(page), /Hip Thrust/).tap();
    await sheet(page).getByText('Already programmed or selected').waitFor();
    assert.equal(await sheet(page).locator('form').count(), 0);
    await button(sheet(page), 'Close without changes').tap();
    const leg = slot(page, 'd1-t3c');
    await leg.locator('input[step="5"]').first().fill('75');
    await leg.locator(picker).selectOption('romanian-deadlift');
    await leg.getByRole('heading', { name: 'Romanian Deadlift', exact: true }).waitFor();
    assert.equal(await leg.locator('input[step="5"]').first().inputValue(), '');
    assert.ok(await row.locator('option[value="romanian-deadlift"]').evaluate(el => el.disabled));
    await leg.locator('input[step="5"]').first().fill('95');
    await button(leg, 'Log set').first().tap();
    await button(leg, 'Undo set 1').waitFor();
    assert.ok(await leg.locator(picker).isDisabled());
    const saved = await draft(page);
    await page.reload();
    await button(leg, 'Undo set 1').waitFor();
    assert.deepEqual(await draft(page), saved);
    assert.equal(saved.exercises.find(e => e.slotId === 'd1-t3c').sets[0].load, 95);
    assert.equal(saved.exercises.filter(e => movements.includes(e.exerciseId)).length, 2);
    await page.context().close();
    console.log('PASS cross-job swaps, own starting loads, duplicate exclusion, locked logged sets and offline persistence');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
