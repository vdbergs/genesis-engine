import { expect, test } from '@playwright/test';

test('open the proposals panel from HQ and approve one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  const open = page.getByTestId('hq-proposals');
  await expect(open).toHaveText('CEO proposals (2)');
  await open.click();
  await expect(page.getByTestId('proposals-panel')).toBeVisible();
  await expect(page.getByTestId('proposal')).toHaveCount(2);
  await page.getByTestId('proposal-approve').first().click();
  await expect(page.getByTestId('proposal')).toHaveCount(1);
});
