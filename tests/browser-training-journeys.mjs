// Exercise the template editor and history controls through the UI. Only disposable local records.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const proxy = 'http://127.0.0.1:1';
let browser;
try {
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce',
    serviceWorkers: 'block', locale: 'en-US', timezoneId: 'America/New_York',
  });
  const now = Date.parse('2026-12-29T14:00Z');
  await context.clock.setFixedTime(new Date(now));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  context.setDefaultTimeout(9500);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const tap = (name, scope) => button(name, scope).tap();
  const nav = name => tap(name, page.getByRole('navigation', { name: 'Primary navigation' }));
  const read = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('JackedAndTan2_LocalDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['profiles', 'activeSessions', 'sessions']);
      const owner = tx.objectStore('profiles').get('template-test');
      const draft = tx.objectStore('activeSessions').get('template-test');
      const history = tx.objectStore('sessions').getAll();
      tx.oncomplete = () => {
        db.close();
        resolve({ owner: owner.result, draft: draft.result, history: history.result });
      };
      tx.onabort = () => reject(tx.error);
    };
  }));
  const owner = profile({
    id: 'template-test', gender: 'female', currentDay: 2, workoutView: 'focus', autoStartRest: false, tone: 'off',
    unit: 'kg', equipmentIncrement: 2.5, barbellWeight: 20,
    schedule: { anchor: '2026-12-28', days: [0, 1, 3, 4], moves: {} },
  });
  const program = completeSession(owner, 1, 1, now - 86400000);
  await page.goto(origin);
  await button('Import existing backup').waitFor();
  await page.locator('input[accept*="json"]').setInputFiles({
    name: 'template-owner.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: now,
      profiles: [owner], sessions: [program], activeSessions: [], runs: [] })),
  });
  await button('Start workout').waitFor();
  const initial = await read();
  await nav('Program');
  const editor = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Custom workouts' }) });
  await tap('Create your first custom workout', editor);
  assert.equal(await button('Start custom workout', editor).isDisabled(), true);
  await editor.getByLabel('Custom workout name').fill('Strength pair');
  await button('Strength pair', editor).waitFor();
  const add = editor.getByLabel('Add exercise');
  await add.selectOption('bench-press');
  await button('Remove Bench Press', editor).waitFor();
  assert.equal(await add.locator('option[value="bench-press"]').count(), 0);
  await add.selectOption('hip-thrust');
  await tap('Move Hip Thrust up', editor);
  await editor.getByText('1. Hip Thrust', { exact: true }).waitFor();
  const first = editor.getByRole('article').first();
  await tap('+ Add set', first);
  await first.getByRole('combobox').nth(1).selectOption('failure');
  await first.locator('input:disabled').waitFor();
  const [original] = (await read()).owner.customWorkoutTemplates;
  assert.deepEqual(original.exercises.map(item => item.exerciseId), ['hip-thrust', 'bench-press']);
  await tap('Duplicate workout', editor);
  await button('Strength pair copy', editor).waitFor();
  await tap('Remove Bench Press', editor);
  await button('Remove Bench Press', editor).waitFor({ state: 'detached' });
  await tap('Remove set 1', first);
  await button('Remove set 2', first).waitFor({ state: 'detached' });
  await page.reload();
  await nav('Program');
  await tap('Strength pair copy', editor);
  const [saved, copy] = (await read()).owner.customWorkoutTemplates;
  assert.deepEqual(saved, original);
  assert.notEqual(copy.id, original.id);
  assert.deepEqual(copy.exercises.map(item => item.sets.map(set => set.mode)), [['failure']]);
  console.log('PASS custom editor creation, duplicate filtering, exercise reorder, clone isolation and durable set changes');

  await tap('Start custom workout', editor);
  await button('Log set').waitFor();
  const started = (await read()).draft;
  assert.equal(started.customTemplateId, copy.id);
  assert.equal(started.exercises[0].sets[0].unit, 'kg');
  await nav('Program');
  assert.equal(await button('Finish current workout first', editor).isDisabled(), true);
  await tap('Strength pair copy', editor);
  page.once('dialog', dialog => dialog.accept());
  await tap('Delete custom workout', editor);
  await button('Strength pair copy', editor).waitFor({ state: 'detached' });
  await page.reload();
  await button('Log set').waitFor();
  assert.deepEqual((await read()).draft, started);
  const inputs = page.locator('.log-set[data-current="true"] input');
  await inputs.first().fill('72.5');
  await inputs.last().fill('9');
  await tap('Log set');
  await page.getByRole('heading', { name: 'All sets logged' }).waitFor();
  await tap('Finish workout');
  await tap('Done', page.getByRole('dialog', { name: 'Workout summary' }));
  const completed = await read();
  assert.equal(completed.draft, undefined);
  assert.equal(completed.history.length, 2);
  const row = completed.history.find(session => session.sessionId === started.sessionId);
  assert.equal(row.status, 'completed');
  assert.equal(row.customTemplateId, copy.id);
  assert.equal(row.customName, copy.name);
  assert.equal(row.exercises.length, 1);
  const set = row.exercises[0].sets[0];
  assert.deepEqual([set.actualReps, set.load, set.unit, set.customMode], [9, 72.5, 'kg', 'failure']);
  assert.deepEqual([completed.owner.currentWeek, completed.owner.currentDay], [1, 2]);
  assert.deepEqual(completed.owner.schedule, initial.owner.schedule);
  console.log('PASS deleting an active template preserves its draft across reload and completion leaves the program schedule intact');

  await nav('Progress');
  const history = page.locator('#progress-history');
  const custom = history.locator('article').filter({ hasText: copy.name });
  await custom.locator('button[aria-expanded]').tap();
  await tap('Edit without advancing', custom);
  await page.getByText('Add workout note', { exact: true }).tap();
  await page.getByLabel('Workout note', { exact: true }).fill('Controlled eccentric');
  await tap('Save edits');
  await button('Start workout').waitFor();
  const edited = (await read()).history;
  assert.equal(edited.length, 2);
  const updated = edited.find(session => session.sessionId === row.sessionId);
  assert.equal(updated.note, 'Controlled eccentric');
  assert.equal(updated.completedTime, row.completedTime);
  assert.deepEqual(updated.exercises, row.exercises);
  await nav('Progress');
  if (await custom.locator('button[aria-expanded]').getAttribute('aria-expanded') === 'false') {
    await custom.locator('button[aria-expanded]').tap();
  }
  await custom.getByText(/Controlled eccentric/).waitFor();
  page.once('dialog', dialog => dialog.dismiss());
  await tap('Delete', custom);
  assert.deepEqual((await read()).history, edited);
  page.once('dialog', dialog => dialog.accept());
  await tap('Delete', custom);
  await custom.waitFor({ state: 'detached' });
  await page.reload();
  await button('Start workout').waitFor();
  const final = await read();
  assert.deepEqual(final.history, initial.history);
  assert.deepEqual(final.owner.customWorkoutTemplates, [original]);
  assert.deepEqual([final.owner.currentWeek, final.owner.currentDay], [1, 2]);
  assert.deepEqual(final.owner.schedule, initial.owner.schedule);
  assert.deepEqual(errors, []);
  console.log('PASS history edit retains original date, canceled and confirmed deletion preserve programmed history and templates');
} finally {
  await browser?.close();
  await server.close();
}
