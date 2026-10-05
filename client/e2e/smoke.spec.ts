import { expect, test } from '@playwright/test';

test('renders the world canvas and keeps drawing frames', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/?style=painterly&fixture=quiet');
  await expect(page.getByTestId('world-canvas')).toBeVisible();
  await expect(page.locator('#hud')).toBeAttached();

  await page.waitForFunction(() => window.__genesis?.frames > 0);
  const first = await page.evaluate(() => window.__genesis.frames);
  await page.waitForFunction((n) => window.__genesis.frames > n, first);

  const stats = await page.evaluate(() => window.__genesis);
  expect(stats.drawCalls).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
