import { expect, test, type Page } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('the Board opens as a sheet that fits 390 px, with tabs that switch lanes', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('hq-board').tap();
  const panel = page.getByTestId('board-panel');
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // A bottom sheet: it ends at the bottom of the viewport.
  expect(box.y + box.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);

  // One lane at a time, picked with the column tabs.
  await expect(page.getByTestId('board-tabs')).toBeVisible();
  await expect(page.getByTestId('board-lane-ideas')).toBeVisible();
  await expect(page.getByTestId('board-lane-review')).toBeHidden();
  await page.getByTestId('board-tab-review').tap();
  await expect(page.getByTestId('board-lane-review')).toBeVisible();
  await expect(page.getByTestId('board-lane-ideas')).toBeHidden();
  const card = page.getByTestId('board-card-231');
  expect((await card.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByTestId('board-tab-review').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalOverflow(page)).toBe(true);

  await card.tap();
  const detail = page.getByTestId('board-detail');
  await expect(detail).toBeVisible();
  const detailBox = (await detail.boundingBox())!;
  expect(detailBox.x + detailBox.width).toBeLessThanOrEqual(390);
  await page.getByTestId('board-detail-close').tap();
  await expect(detail).toBeHidden();

  await page.getByTestId('board-close').tap();
  await expect(panel).toBeHidden();
});
