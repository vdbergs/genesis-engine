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
  // `hq.gauge` comes from the store's usage; wait in case it lands after the first sync.
  await page.waitForFunction(() => window.__genesis.hq.gauge === 'amber');
  expect(errors).toEqual([]);
});

test('?source=live shows the disconnected banner when the event stream is blocked', async ({ page }) => {
  // /api/events is a WebSocket, which page.route cannot intercept.
  await page.routeWebSocket('**/api/events', (ws) => ws.close());
  await page.goto('/?source=live');
  await expect(page.getByTestId('town-disconnected')).toBeVisible({ timeout: 15000 });
});

test('?fixture=greybox labels HQ, the warehouse and the airstrip and draws their roads', async ({ page }) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  const town = await page.evaluate(() => window.__genesis.town);
  expect([...town.labels].sort()).toEqual(['Airstrip', 'HQ', 'Warehouse']);
  expect(town.roads).toBe(2);
});
