import { expect, test } from '@playwright/test';

test('Reviews: open from HQ, view a request, approve it; it moves to the Archive tab', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  const hq = page.getByTestId('hq-panel');
  if ((await hq.getAttribute('data-collapsed')) === 'true') await page.getByTestId('hq-toggle').click();
  await expect(page.getByTestId('hq-reviews')).toHaveText('Reviews (3)');
  await page.getByTestId('hq-reviews').click();

  await expect(page.getByTestId('review-panel')).toBeVisible();
  await page.getByTestId('review-item-3').click();
  await expect(page.getByTestId('review-detail-title')).toHaveText('Does this layout read well on the phone?');
  await expect(page.getByTestId('review-visuals').locator('img')).toBeVisible();
  await page.getByTestId('review-approve').click();

  await expect(page.getByTestId('review-item-3')).toHaveCount(0);
  await expect(page.getByTestId('review-tab-open')).toHaveText('Open (2)');
  await page.getByTestId('review-tab-archive').click();
  await expect(page.getByTestId('review-item-3')).toBeVisible();
  await page.getByTestId('review-item-3').click();
  await expect(page.getByTestId('review-answer')).toBeHidden();
});
