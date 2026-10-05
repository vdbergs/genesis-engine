import { expect, test } from '@playwright/test';

test('?fixture=greybox shows HQ and four factories with a clean console', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 5);
  expect(await page.evaluate(() => window.__genesis.factories)).toBe(4);
  expect(await page.evaluate(() => window.__genesis.hq.gauge)).toBe('amber');
  expect(errors).toEqual([]);
});
