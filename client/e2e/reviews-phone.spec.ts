import { expect, test } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

test('Reviews open as a sheet on the phone: view a request, approve it; it moves to the Archive tab', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await expect(page.getByTestId('hq-reviews')).toHaveText('Reviews (3)');
  await page.getByTestId('hq-reviews').tap();
  const panel = page.getByTestId('review-panel');
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // A bottom sheet: it ends at the bottom of the viewport.
  expect(box.y + box.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);

  await page.getByTestId('review-item-3').tap();
  await expect(page.getByTestId('review-detail-title')).toHaveText('Does this layout read well on the phone?');
  await expect(page.getByTestId('review-visuals').locator('img')).toBeVisible();
  await page.getByTestId('review-approve').tap();

  await expect(page.getByTestId('review-item-3')).toHaveCount(0);
  await expect(page.getByTestId('review-tab-open')).toHaveText('Open (2)');
  await page.getByTestId('review-tab-archive').tap();
  await expect(page.getByTestId('review-item-3')).toBeVisible();
  await page.getByTestId('review-item-3').tap();
  await expect(page.getByTestId('review-answer')).toBeHidden();
});
