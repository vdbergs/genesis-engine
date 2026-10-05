import { expect, test } from '@playwright/test';

test('busy fixture shows both meters, tokens saved and the feed', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await expect(page.getByTestId('resource-bar')).toBeVisible();
  await expect(page.getByTestId('meter-weekly-track')).toHaveAttribute('aria-valuenow', '38');
  await expect(page.getByTestId('meter-five-hour-track')).toHaveAttribute('aria-valuenow', '35');
  await expect(page.getByTestId('paused-badge')).toBeHidden();
  await expect(page.getByTestId('tokens-saved-value')).toHaveText('42k');
  await expect(page.getByTestId('event-feed-item')).not.toHaveCount(0);
});

test('limit fixture shows the paused badge and the feed collapses', async ({ page }) => {
  await page.goto('/?fixture=limit');
  await expect(page.getByTestId('paused-badge')).toHaveText('Paused · awaiting CEO');
  await page.keyboard.press('Escape'); // dismiss the limit prompt, which covers the feed
  await page.getByTestId('event-feed-toggle').click();
  await expect(page.getByTestId('event-feed-list')).toBeHidden();
});
