// Run against a local production build with sync disabled. Use only disposable browser storage.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { register } from 'tsx/esm/api';
import { preview } from 'vite';

register();
const { profile, completeSession } = await import('./helpers.ts');
const { BACKUP_APP, SCHEMA_VERSION } = await import('../src/storage/schema.ts');
const { THEMES } = await import('../src/lib/theme.ts');

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const engine = process.env.JNT2_WEBKIT === '1' ? webkit : chromium;
const errors = [];
let browser;
try {
  // Playwright forces Chromium loopback traffic through its proxy, even with a bypass.
  // Use Chromium's own flags so the local preview remains reachable while external requests stay blocked.
  const proxy = 'http://127.0.0.1:1';
  browser = await engine.launch(engine === chromium
    ? { args: ['--proxy-server=' + proxy, '--proxy-bypass-list=127.0.0.1'] }
    : { proxy: { server: proxy, bypass: '127.0.0.1' } });
  const context = await browser.newContext({
    hasTouch: true, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/New_York',
    viewport: { width: 390, height: 844 }, colorScheme: 'light',
  });
  context.setDefaultTimeout(9000);
  await context.clock.setFixedTime(new Date('2026-12-28T15:00Z'));
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const nav = name => page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name, exact: true }).tap();
  const checkWidth = async () => {
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(size[0] <= size[1] + 1, JSON.stringify(size));
  };
  const owner = profile({
    id: 'dashboard-fixture', name: 'Taylor', gender: 'female', currentWeek: 3, currentDay: 1,
    colorTheme: 'blue', appearanceMode: 'dark',
    schedule: { anchor: '2026-12-14', days: [0, 1, 3, 4], moves: {} },
  });
  const sessions = Array.from({ length: 8 }, (_, index) => completeSession(
    owner, 1 + Math.floor(index / 4), 1 + index % 4,
    Date.parse('2026-12-14T14:00Z') + 86400000 * (7 * Math.floor(index / 4) + owner.schedule.days[index % 4]),
  ));
  await page.goto(origin);
  await button('Import existing backup').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.locator('input[accept*="json"]').setInputFiles({
    name: 'dashboard.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: 1000,
      profiles: [owner], sessions, activeSessions: [], runs: [] })),
  });
  await button('Start workout').waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('.today-spark').count(), 3);
  const cached = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys()).find(key => key.startsWith('jnt2-app-')));
    return (await cache.keys()).map(entry => new URL(entry.url).pathname);
  });
  for (const asset of ['inter-latin-', 'female-front.webp', 'female-back.webp', 'male-front.webp', 'male-back.webp']) {
    assert.ok(cached.some(path => path.includes(asset)), asset);
  }
  // WebKit's simulated offline mode can block service worker navigations too.
  // Stop the only allowed server to exercise a real cache-only restart.
  if (engine === webkit) {
    await context.unrouteAll();
    await page.reload();
    await button('Start workout').waitFor();
    await server.close();
  } else {
    await context.setOffline(true);
  }
  await page.reload();
  await button('Start workout').waitFor();
  // Rotate after disconnecting. Both crops must be in the installed shell.
  const scene = () => page.locator('#root').evaluate(root => {
    const { position, display, backgroundImage } = getComputedStyle(root, '::before');
    return { position, display, backgroundImage };
  });
  for (const [width, height, portrait] of [[844, 390, false], [390, 844, true]]) {
    await page.setViewportSize({ width, height });
    const { position, display, backgroundImage } = await scene();
    assert.equal(position, 'fixed');
    assert.notEqual(display, 'none');
    const path = cached.find(path => path.includes('/coast-') && backgroundImage.includes(path));
    assert.ok(path, 'The active coastline must be cached');
    assert.equal(path.includes('/coast-phone-'), portrait);
    assert.equal(await page.evaluate(async path => {
      const image = new Image();
      image.src = path;
      await image.decode();
      return image.naturalHeight > image.naturalWidth;
    }, path), portrait);
  }
  await page.emulateMedia({ contrast: 'more' });
  assert.equal((await scene()).display, 'none');
  await page.emulateMedia({ contrast: 'no-preference' });
  if (engine === chromium) {
    // Playwright has no reduced-transparency option in emulateMedia.
    const session = await context.newCDPSession(page);
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    assert.equal((await scene()).display, 'none');
    await session.detach();
  }
  assert.notEqual((await scene()).display, 'none');
  console.log('PASS offline phone rotation, fixed coast images and accessibility preferences');
  await nav('Settings');
  const colors = page.getByRole('radiogroup', { name: 'Color theme' });
  const brightness = page.getByLabel('Brightness');
  for (const mode of ['light', 'dark']) {
    await brightness.selectOption(mode);
    await page.waitForFunction(mode => document.documentElement.dataset.mode === mode, mode);
    for (const [theme, palette] of Object.entries(THEMES)) {
      await colors.getByRole('radio', { name: palette.label, exact: true }).tap();
      await page.waitForFunction(name => document.documentElement.dataset.theme === name, theme);
      const [accent, chrome] = await page.evaluate(() => [
        getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(),
        document.querySelector('meta[name="theme-color"]').content,
      ]);
      assert.equal(accent, mode === 'dark' ? palette.darkAccent : palette.accent);
      assert.equal(chrome, mode === 'dark' ? '#080b0f' : palette.paper);
    }
  }
  await brightness.selectOption('system');
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'dark');
  await page.getByLabel('Seasonal pack').selectOption('winter');
  await page.waitForFunction(() => document.documentElement.dataset.seasonal === 'winter');
  await page.getByLabel('Seasonal pack').selectOption('none');
  await page.waitForFunction(() => !document.documentElement.dataset.seasonal);
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.mode, document.documentElement.dataset.theme]), ['dark', 'rose']);
  console.log('PASS five accents in light and dark, system appearance, seasonal override and offline reload');

  for (const width of [320, 440, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 400 ? 700 : 940 });
    await nav('Today');
    await button('Start workout').waitFor();
    await checkWidth();
    await nav('Program');
    await page.getByRole('heading', { name: 'December 2026' }).waitFor();
    if (width < 600) {
      await button('Show month').tap();
      await button('Show selected week').tap();
    }
    await checkWidth();
    await nav('Progress');
    const picker = page.getByLabel('Inspect muscle');
    await button('Assisting').tap();
    await picker.selectOption('triceps');
    await page.getByRole('button', { name: /Front Chest,/ }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await picker.inputValue(), 'chest');
    await button('Primary').tap();
    assert.equal(await picker.locator('option').count(), 19);
    await checkWidth();
    for (const screen of ['Activity', 'Together', 'Settings']) {
      await nav(screen);
      await checkWidth();
    }
  }
  console.log('PASS all dashboard destinations, month controls and keyboard muscle selection across four widths');

  await page.setViewportSize({ width: 390, height: 844 });
  await nav('Today');
  const panelOpacity = selector => page.locator(selector).first().evaluate(async panel => {
    // The mode attribute updates before the background transition finishes.
    await Promise.all(panel.getAnimations().filter(a => a.transitionProperty === 'background-color').map(a => a.finished));
    const color = getComputedStyle(panel).backgroundColor;
    return Number.parseFloat(color.split(',')[3] ?? '1');
  });
  const dashboard = {};
  for (const mode of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: mode });
    await page.waitForFunction(mode => document.documentElement.dataset.mode === mode, mode);
    dashboard[mode] = await panelOpacity('.today-plan');
  }
  await button('Start workout').tap();
  await button('Go to set').waitFor();
  for (const mode of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: mode });
    await page.waitForFunction(mode => document.documentElement.dataset.mode === mode, mode);
    for (const selector of ['.session-controls', '.session-monitor figure', '.exercise-card']) {
      const opacity = await panelOpacity(selector);
      assert.ok(opacity > dashboard[mode] && opacity < 1, mode + ' ' + selector);
    }
  }
  await page.emulateMedia({ contrast: 'more' });
  assert.equal(await panelOpacity('.exercise-card'), 1);
  await page.emulateMedia({ contrast: 'no-preference' });
  console.log('PASS more opaque workout panels in both modes and solid panels with increased contrast');
  await button('Go to set').tap();
  const current = page.locator('[data-current="true"]');
  await current.waitFor();
  await button('Open rest timer').tap();
  await button('Close rest timer dialog').tap();
  await current.getByRole('button', { name: 'Log set', exact: true }).tap();
  await button('Undo set 1').waitFor();
  await page.reload();
  await button('Undo set 1').waitFor();
  await checkWidth();
  assert.deepEqual(errors, []);
  console.log('PASS offline log, set shortcut, rest timer, saved draft and local assets in ' + engine.name());
} finally {
  await browser?.close();
  if (server.httpServer.listening) await server.close();
}
