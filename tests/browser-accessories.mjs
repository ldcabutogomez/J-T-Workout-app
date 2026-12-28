// Run after a local production build with sync disabled, using node tests/browser-accessories.mjs.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { assertNoHorizontalClipping, origin, stopPreview, waitForPreview } from './browserHelpers.mjs';

let browser;
try {
  await waitForPreview();
  browser = await chromium.launch({ args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
  await context.clock.setFixedTime(new Date('2026-10-05T12:00:00'));
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const tap = (name, root = page) => root.getByRole('button', { name, exact: true }).tap();
  await page.goto(origin);
  await tap('Create my profile');
  await page.getByPlaceholder('Your name').fill('Demo A');
  await page.getByRole('radio', { name: 'Female' }).tap();
  await tap('Next');
  await tap('Next');
  for (const [name, value] of [['Squat', '220'], ['Bench Press', '150'], ['Deadlift', '290'], ['Military Press', '80']]) {
    await page.getByLabel(name + ' (lb)', { exact: true }).fill(value);
  }
  await tap('Next');
  await tap('Next');
  await tap('Start training');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await tap('Customize Workout');
  const dialog = page.getByRole('dialog', { name: 'Customize Workout' });
  for (const [name, scope, button] of [
    ['Bulgarian Split Squat', 'both', 'Add & start workout'],
    ['Hip Thrust', 'day', 'Add to workout'],
    ['Romanian Deadlift', 'once', 'Add to workout'],
  ]) {
    await tap(name, dialog);
    await dialog.getByLabel('Apply to').selectOption(scope);
    await dialog.getByLabel('Load (lb)').fill('20');
    await tap(button, dialog);
    await dialog.locator('form').waitFor({ state: 'hidden' });
  }
  await tap('Done', dialog);
  await tap('Move Hip Thrust up');
  await page.locator('[data-date="extra-hip-thrust"] + [data-date="extra-bulgarian-split-squat"]').waitFor();
  const split = page.locator('[data-date="extra-bulgarian-split-squat"]');
  await split.getByRole('button', { name: 'Log set' }).first().tap();
  await split.getByRole('button', { name: 'Undo set 1' }).waitFor();
  await tap('Customize Workout');
  await tap('Bulgarian Split Squat', dialog);
  assert.equal(await dialog.locator('form').count(), 0);
  await tap('Remove Bulgarian Split Squat from future Day 1', dialog);
  await dialog.getByText(/Removed from future/).waitFor();
  await tap('Done', dialog);
  await page.reload();
  await split.getByText('10 reps @ 20 lb').waitFor();
  await tap('Customize Workout');
  await dialog.getByText('Every Day 3').waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await assertNoHorizontalClipping(page, 'lower accessories');
  assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  await tap('Done', dialog);
  await tap('Add exercise');
  await page.getByLabel('Search or type an exercise name').fill('RDLs');
  assert.equal(await page.getByRole('button', { name: /Romanian Deadlift Already/ }).isDisabled(), true);
  await tap('Cancel');
  console.log('PASS: accessory scopes, offline work, order, same-movement exclusion, stop recurrence, logged-set preservation and narrow reflow.');
} finally {
  await browser?.close();
  await stopPreview();
}
