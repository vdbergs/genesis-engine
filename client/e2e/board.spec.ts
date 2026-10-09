import { expect, test } from '@playwright/test';

test('the Board opens from HQ: lanes, a card with its notes, and adding an idea', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-board').click();
  const panel = page.getByTestId('board-panel');
  await expect(panel).toBeVisible();

  // Desktop: every lane side by side, no column tabs.
  for (const lane of [
    'ideas',
    'backlog',
    'planning',
    'plan-review',
    'in-progress',
    'review',
    'critic-review',
    'qa',
    'needs-you',
    'parked',
    'shipped',
    'warehouse',
    'github-sync',
  ]) {
    await expect(page.getByTestId(`board-lane-${lane}`)).toBeVisible();
  }
  await expect(page.getByTestId('board-tabs')).toBeHidden();
  await expect(page.getByTestId('board-warehouse')).toHaveText('Waiting for GitHub: 2');
  await expect(page.getByTestId('board-countdown')).toHaveText(/^Next flight in \d+:\d\d$/);
  await expect(page.getByTestId('board-last-flight')).toContainText('shipped');

  // A card opens its detail: the body and the reviewer and critic notes, in order.
  await page.getByTestId('board-card-231').click();
  const detail = page.getByTestId('board-detail');
  await expect(detail).toBeVisible();
  await expect(page.getByTestId('board-detail-title')).toHaveText('#231 CI: time the test step out');
  await expect(page.getByTestId('board-comment-author')).toHaveText(['reviewer', 'critic']);
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(panel).toBeVisible();

  await page.getByTestId('board-add-title').fill('Rooftop garden');
  await page.getByTestId('board-add-idea').click();
  await expect(page.getByTestId('board-lane-ideas').locator('.ge-board-card').first()).toContainText('Rooftop garden');
  await expect(page.getByTestId('board-add-title')).toHaveValue('');

  await page.getByTestId('board-close').click();
  await expect(panel).toBeHidden();
});
