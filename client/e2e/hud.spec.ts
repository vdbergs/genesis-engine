import { expect, test } from '@playwright/test';

test('busy fixture shows both meters, the savings and the feed', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await expect(page.getByTestId('resource-bar')).toBeVisible();
  await expect(page.getByTestId('meter-weekly-track')).toHaveAttribute('aria-valuenow', '38');
  await expect(page.getByTestId('meter-five-hour-track')).toHaveAttribute('aria-valuenow', '35');
  await expect(page.getByTestId('paused-badge')).toBeHidden();
  // Savings come from Headroom (#185); in a fixture there is no proxy, so it reads "no data".
  await expect(page.getByTestId('savings-item')).toBeVisible();
  await expect(page.getByTestId('savings-value')).not.toBeEmpty();
  await expect(page.getByTestId('event-feed-item')).not.toHaveCount(0);
});

test('limit fixture shows the paused badge and the feed collapses', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=limit');
  await expect(page.getByTestId('paused-badge')).toHaveText('Paused · awaiting CEO');
  await page.getByTestId('event-feed-toggle').click();
  await expect(page.getByTestId('event-feed-list')).toBeHidden();
});
