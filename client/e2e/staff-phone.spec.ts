import { expect, test, type Page } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('Staff opens as a sheet that fits 390 px, and the terminal is readable', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('hq-staff').tap();
  const panel = page.getByTestId('staff-panel');
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // A bottom sheet: it ends at the bottom of the viewport.
  expect(box.y + box.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);

  const card = page.getByTestId('staff-card-s-102');
  await expect(card).toBeVisible();
  const cardBox = (await card.boundingBox())!;
  expect(cardBox.height).toBeGreaterThanOrEqual(44);
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(390);
  expect(await noHorizontalOverflow(page)).toBe(true);

  await card.tap();
  const detail = page.getByTestId('staff-detail');
  await expect(detail).toBeVisible();
  const detailBox = (await detail.boundingBox())!;
  expect(detailBox.x).toBeGreaterThanOrEqual(0);
  expect(detailBox.x + detailBox.width).toBeLessThanOrEqual(390);
  const terminal = page.getByTestId('staff-terminal');
  await expect(terminal).toBeVisible();
  await expect(terminal.getByTestId('staff-line').first()).toBeVisible();
  const termBox = (await terminal.boundingBox())!;
  expect(termBox.height).toBeGreaterThanOrEqual(150);
  expect(termBox.x + termBox.width).toBeLessThanOrEqual(390);
  const fontSize = await terminal.evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
  expect(fontSize).toBeGreaterThanOrEqual(12);
  expect(await noHorizontalOverflow(page)).toBe(true);

  await page.getByTestId('staff-detail-close').tap();
  await expect(detail).toBeHidden();
  await page.getByTestId('staff-close').tap();
  await expect(panel).toBeHidden();
});
