// Disposable synthetic profiles in a production build, all external traffic blocked.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { createWorkoutSession } = await import('../src/engine/sessionEngine.ts');
const { getDayPrescription } = await import('../src/program/prescriptions.ts');
const server = await preview({ configFile: false, build: { outDir: process.env.JNT2_EQUIPMENT_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;

try {
  browser = await chromium.launch({ args: [
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1', '--disable-background-networking',
  ] });
  const context = await browser.newContext({ viewport: { width: 320, height: 670 }, hasTouch: true,
    timezoneId: 'America/New_York', reducedMotion: 'reduce', colorScheme: 'dark' });
  const now = Date.parse('2026-12-28T14:00:00Z');
  await context.clock.setFixedTime(new Date(now));
  context.setDefaultTimeout(10000);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const owner = profile({ id: 'equipment-fixture', name: 'Taylor', gender: 'female' });
  const draft = createWorkoutSession(owner, getDayPrescription(1, 1, owner), now - 60000);
  const history = [21, 7].map((days, i) => {
    const session = completeSession(owner, i + 2, 1, now - days * 86400000);
    session.exercises[0].sets[0].load = i ? 225 : 200;
    session.exercises[0].sets[0].actualReps = 10;
    return session;
  });
  await context.addInitScript(({ owner, draft, history }) => {
    if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
    localStorage.setItem('jnt2_locked_profile', owner.id);
    const open = indexedDB.open('JackedAndTan2_LocalDB', 3);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('profiles', { keyPath: 'id' }).put(owner);
      open.result.createObjectStore('activeSessions', { keyPath: 'profileId' }).put(draft);
      const sessions = open.result.createObjectStore('sessions', { keyPath: 'sessionId' });
      history.forEach(session => sessions.put(session));
      open.result.createObjectStore('demoSessions', { keyPath: 'sessionId' });
      open.result.createObjectStore('runs', { keyPath: 'runId' });
    };
    open.onsuccess = () => open.result.close();
  }, { owner, draft, history });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const tap = (name, scope = page) => scope.getByRole('button', { name, exact: true }).tap();
  const field = (name, scope = page) => scope.getByLabel(name, { exact: true });
  const read = (name = 'activeSessions') => page.evaluate(store => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => { db.close(); resolve(request.result); };
      request.onerror = () => reject(request.error);
    };
  }), name);
  const visible = async selector => {
    const clipped = await page.locator(selector).evaluate(el => el.scrollWidth > el.clientWidth + 1);
    assert.equal(clipped, false, selector);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  await page.goto(origin);
  await page.getByText('Workout in progress', { exact: true }).waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  const original = await read();
  const records = await read('sessions');
  await tap('Settings');
  const gyms = page.locator('.gym-settings');
  await gyms.locator('summary').tap();
  await tap('Add gym', gyms);
  await field('Gym name', gyms).fill('Gym A');
  await field('Dumbbell increment (lb)', gyms).fill('2.5');
  await tap('+ Add specialty bar', gyms);
  await field('Bar name 2', gyms).fill('Safety bar');
  await field('Bar weight 2', gyms).fill('55');
  await tap('+ Add machine', gyms);
  await field('Machine name 1', gyms).fill('Curl stack');
  await field('Machine weights 1', gyms).fill('15, 30, 55');
  await visible('.gym-editor');
  await tap('Save and use gym', gyms);
  await gyms.getByText('Gym preferences saved.').waitFor();
  await tap('Today');
  const sheet = page.getByRole('dialog', { name: 'Exercise history' });
  await tap('History and setup for Back Squat');
  await sheet.getByText('12.5%').waitFor();
  await sheet.getByRole('img', { name: 'Heaviest set · lb over 2 sessions' }).waitFor();
  await visible('.history-body');
  await sheet.getByLabel('Bar for this exercise').selectOption('Safety bar');
  await field('Equipment setup', sheet).fill('Rack pins 8');
  await field('Personal notes', sheet).fill('Comfortable stance');
  // Abort after the storage request succeeds. A failed transaction must leave
  // the form intact and cannot announce a successful save.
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
  await tap('Save notes', sheet);
  await page.getByRole('button', { name: 'Retry save', exact: true }).waitFor();
  assert.equal(await sheet.getByText('Notes saved for this setup.').count(), 0);
  assert.deepEqual((await read('profiles'))[0].equipment.notes, []);
  await tap('Retry save');
  await sheet.getByText('Notes saved for this setup.').waitFor();
  await tap('Close exercise history', sheet);
  await tap('History and setup for Leg Curl');
  await sheet.getByLabel('Machine for weight buttons').selectOption('Curl stack');
  await tap('Save notes', sheet);
  await sheet.getByText('Notes saved for this setup.').waitFor();
  await tap('Close exercise history', sheet);
  await page.reload();
  await page.getByText('Rack pins 8', { exact: true }).waitFor();
  await tap('History and setup for Back Squat');
  assert.equal(await field('Personal notes', sheet).inputValue(), 'Comfortable stance');
  await tap('Close exercise history', sheet);
  const leg = page.locator('[data-date="d1-t3b"] .log-set').first();
  await leg.locator('input').first().fill('30');
  await tap('Increase Load (lb)', leg);
  assert.equal(await leg.locator('input').first().inputValue(), '55');
  assert.equal(await leg.getByText(/Plates for/).count(), 0);
  const curl = page.locator('[data-date="d1-t3d"] .log-set').first();
  await curl.locator('input').first().fill('15');
  await tap('Increase Load (lb)', curl);
  assert.equal(await curl.locator('input').first().inputValue(), '17.5');
  assert.deepEqual(await read(), original);
  assert.deepEqual(await read('sessions'), records);
  console.log('PASS gym configuration, atomic note retry, history, narrow layout, offline reload and weight buttons');

  await tap('Focus mode');
  await tap('History and setup for Back Squat');
  assert.equal(await field('Equipment setup', sheet).inputValue(), 'Rack pins 8');
  await tap('Close exercise history', sheet);
  const current = page.locator('.log-set[data-current="true"]');
  await current.locator('input').first().fill('235');
  await tap('Log set', current);
  await page.locator('[role="progressbar"][aria-valuenow="1"]').waitFor();
  await current.locator('input').first().fill('245');
  await tap('Plates for 245 lb', current);
  const calculator = page.getByRole('dialog', { name: 'Barbell plate calculator' });
  await visible('.plate-dialog');
  assert.equal(await calculator.getByLabel('Current bar total (lb)').inputValue(), '235');
  assert.match(await calculator.innerText(), /Safety bar 55 lb/);
  assert.deepEqual(await calculator.locator('.plate-changes strong').allTextContents(), ['None', '5 lb']);
  await tap('Done', calculator);
  await current.locator('input').first().fill('244');
  await tap('Plates for 244 lb', current);
  await calculator.getByText(/cannot make the target/).waitFor();
  assert.equal(await calculator.locator('.plate-changes').count(), 0);
  await tap('Done', calculator);
  assert.equal(await current.locator('input').first().inputValue(), '244');
  assert.deepEqual((await read())[0].settingsSnapshot, original[0].settingsSnapshot);
  assert.equal((await read())[0].exercises[0].sets[0].load, 235);
  assert.deepEqual(errors, []);
  console.log('PASS Focus history, prior stack, exact change, impossible inventory warning and immutable prescription');
} finally {
  await browser?.close();
  await server.close();
}
