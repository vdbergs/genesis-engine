import { expect, test } from '@playwright/test';

test('the busy fixture shows the one unflown Shipped ticket as a crate and a flight event triggers the take-off', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.waitForFunction(() => window.__genesis.warehouse.crates === 1);
  expect(await page.evaluate(() => window.__genesis.warehouse.plane)).toBe('parked');

  await page.evaluate(() => {
    window.__genesis.applyEvent({
      kind: 'flight',
      factory: 'local',
      flight: 1,
      status: 'shipped',
      items: 1,
      timestamp: Date.now() + 1000,
    });
  });
  await page.waitForFunction(() => window.__genesis.warehouse.plane === 'taxi');
  expect(await page.evaluate(() => window.__genesis.warehouse.planeCrates)).toBe(1);
  await page.waitForFunction(() => window.__genesis.warehouse.plane === 'takeoff');
  expect(await page.evaluate(() => window.__genesis.warehouse.crates)).toBe(0);
});
