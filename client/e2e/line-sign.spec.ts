import { expect, test } from '@playwright/test';

test('?fixture=greybox: clicking a busy line opens the Staff panel on its ticket', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 5);

  // The active factory's line holds #233, which the fixture Staff board has a working card for.
  await page.waitForFunction(() => window.__genesis.lineScreen(233) !== null);
  const at = await page.evaluate(() => window.__genesis.lineScreen(233));
  expect(at).not.toBeNull();
  await page.mouse.click(at!.x, at!.y);

  const panel = page.getByTestId('staff-panel');
  await expect(panel).toBeVisible();
  const card = panel.locator('.ge-staff-card[data-issue="233"]').first();
  await expect(card.getByTestId('staff-ticket')).toContainText('#233');
  await expect(card).toBeFocused();
});
