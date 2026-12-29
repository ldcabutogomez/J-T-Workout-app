// Production assets, disposable IndexedDB and a fixed Monday. No cloud or device data.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { build, preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { computeTotalVolume } = await import('../src/engine/achievements.ts');
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const outDir = await mkdtemp(join(tmpdir(), 'jnt2-recap-'));
const now = Date.parse('2026-12-28T14:00:00Z');
const evidence = process.env.JNT2_EVIDENCE;
const errors = [];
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

  for (const scenario of ['lower', 'baseline', 'higher', 'partial']) {
    const repeat = scenario !== 'baseline';
    const partial = scenario === 'partial';
    const higher = scenario === 'higher';
    const lifter = profile({
      id: 'recap-test', name: 'Jordan', gender: 'female', workoutView: 'focus', tone: 'off',
      weeklyGoalSessions: partial ? 1 : 4, hapticsEnabled: false, soundEnabled: false, colorTheme: repeat ? 'blue' : 'lavender',
      appearanceMode: repeat ? 'dark' : 'light', currentWeek: repeat ? 2 : 1, schedule: {
        anchor: repeat ? '2026-12-21' : '2026-12-28', days: [0, 1, 3, 4],
        moves: repeat ? { W1D4: '2026-12-30' } : {}, ...(repeat && { rollovers: ['W1D4'] }),
      },
    });
    const draft = {
      ...completeSession(lifter, lifter.currentWeek, 1, now - 1800000), status: 'active', completedTime: undefined,
      timer: { accumulatedMs: 0, runningSince: now - 1800000 },
    };
    const history = repeat ? [7, 6, 4].map((days, i) => completeSession(lifter, 1, i + 1, now - days * 86400000)) : [];
    // Same reps with a lighter squat. A PR is possible even with less total volume.
    if (repeat) history[0].exercises[0].sets[0].actualReps = draft.exercises[0].sets[0].actualReps;
    if (higher) for (const row of history[0].exercises) for (const set of row.sets) set.load = 50;
    if (partial) Object.assign(draft.exercises.at(-1).sets.at(-1), { completed: false, actualReps: null, timestamp: undefined });
    const context = await browser.newContext({
      hasTouch: true, locale: 'en-US', timezoneId: 'America/New_York', reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    });
    context.setDefaultTimeout(8000);
    await context.clock.setFixedTime(new Date(now));
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(({ lifter, draft, history }) => {
      if (location.protocol !== 'http:' || localStorage.getItem('jnt2_locked_profile')) return;
      localStorage.setItem('jnt2_locked_profile', lifter.id);
      localStorage.setItem('jnt2_last_backup_at', String(draft.startTime));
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
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    const check = async (locator, name) => {
      await page.evaluate(() => document.fonts.ready);
      for (const width of partial || higher ? [390] : [320, 1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForFunction(width => window.innerWidth === width, width);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const dimensions = await locator.evaluate(el => [el.scrollWidth, el.clientWidth]);
        assert.ok(dimensions[0] <= dimensions[1] + 1, name + ' at ' + width + ' ' + dimensions);
        if (evidence) await locator.screenshot({ path: join(evidence, `${name}-${width}-${scenario}.png`) });
      }
    };
    await page.goto(origin);
    if (partial) page.once('dialog', prompt => prompt.accept());
    await tap(partial ? 'Finish' : 'Finish workout');
    const dialog = page.getByRole('dialog', { name: 'Workout summary' });
    await dialog.getByText('Workout saved on this device').waitFor();
    await dialog.getByText('Private', { exact: true }).waitFor();
    const recap = dialog.locator('.workout-recap');
    const total = computeTotalVolume(draft);
    await recap.getByText(total.toLocaleString('en-US') + ' lb', { exact: true }).waitFor();
    const numbers = await recap.locator('dd').allTextContents();
    const logged = draft.exercises.flatMap(row => row.sets).filter(set => set.completed).length;
    assert.deepEqual(numbers, [repeat ? '1' : '0', String(logged), '30m']);
    if (repeat && !partial) {
      const delta = total - computeTotalVolume(history[0]);
      assert.ok(higher ? delta > 0 : delta < 0);
      await recap.getByText((higher ? '+' : '') + delta.toLocaleString('en-US') + ' lb', { exact: true }).waitFor();
      assert.match(await recap.locator('.recap-comparison').innerText(), /Dec 21, 2026/);
      await recap.getByText('New personal best!').waitFor();
      assert.equal(await recap.locator('.recap-chart span').count(), 2);
    } else {
      if (partial) {
        await recap.getByText('Partial workout saved').waitFor();
        assert.match(await recap.locator('.recap-note').innerText(), /31\/32/);
        assert.match(await dialog.innerText(), /0\.03 more sessions/);
        assert.doesNotMatch(await dialog.innerText(), /Weekly goal hit!/);
      }
      assert.equal(await recap.locator('.recap-chart').count(), 0);
      assert.doesNotMatch(await recap.innerText(), /vs\./);
    }
    await check(recap, 'summary');
    await tap('Done');
    const week = page.locator('.today-week');
    const count = repeat ? 5 : 4;
    const complete = partial ? 0 : 1;
    const expectWeek = async () => {
      await week.getByRole('img', { name: new RegExp(complete + ' of ' + count + ' workouts complete') }).waitFor();
      assert.equal(await week.locator('.week-tally strong').textContent(), repeat ? '4 regular + 1 rollover' : '4 regular');
      assert.equal(await week.locator('.week-ring circle').count(), count);
      assert.equal(await week.locator('.week-ring circle[stroke-opacity="1"]').count(), complete);
      if (partial) assert.match(await week.locator('.week-tally').innerText(), /1 partial/);
    };
    await expectWeek();
    await check(week, 'week');
    await page.reload();
    await expectWeek();
    // The ring should open Calendar via the existing button overlay.
    const ring = week.locator('.week-ring');
    await ring.scrollIntoViewIfNeeded();
    const box = await ring.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('.program-page').waitFor();
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS first and partial recaps, PRs, both volume directions, weekly ring with and without rollover, calendar and reload');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
