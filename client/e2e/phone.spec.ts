import { expect, test, type Page } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('the page loads and the HUD shows usage', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await expect(page.getByTestId('resource-bar')).toBeVisible();
  await expect(page.getByTestId('meter-weekly-track')).toHaveAttribute('aria-valuenow', '38');
  await expect(page.getByTestId('tokens-saved-value')).toHaveText('42k');
});

test('a factory panel opens by tap and closes', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap(); // HQ starts as a closed tab on a phone
  const item = page.getByTestId('factory-list-item').first();
  await item.tap();
  const panel = page.getByTestId('factory-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('factory-repo')).not.toBeEmpty();
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.getByTestId('factory-close-panel').tap();
  await expect(panel).toBeHidden();
});

test('the limit prompt can be answered by tap', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=limit');
  const prompt = page.getByTestId('limit-prompt');
  await expect(prompt).toBeVisible();
  const option = page.getByTestId('limit-raise-60');
  const box = await option.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await option.tap();
  await expect(prompt).toBeHidden();
});

test('no horizontal overflow at 390 px, portrait and landscape', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?style=painterly&fixture=limit');
  await expect(page.getByTestId('limit-prompt')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('the greybox fixture loads on the phone', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 5);
  expect(errors).toEqual([]);
});

test('the phone uses the light render preset', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.frames > 0);
  expect(await page.evaluate(() => window.__genesis.quality)).toBe('low');
});

test('the manifest and apple-touch-icon are linked', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/manifest.webmanifest',
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    'href',
    '/apple-touch-icon.png',
  );
});

const box = async (page: Page, testid: string) => {
  const b = await page.getByTestId(testid).boundingBox();
  if (!b) throw new Error(`${testid} has no box`);
  return b;
};
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the HUD pieces do not cover each other, and HQ and Events start as closed tabs', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  const bar = await box(page, 'resource-bar');
  for (const id of ['hq-controls', 'references-open', 'hq-panel', 'event-feed']) {
    expect(overlaps(bar, await box(page, id)), `${id} overlaps the resource bar`).toBe(false);
  }
  expect(overlaps(await box(page, 'hq-panel'), await box(page, 'event-feed'))).toBe(false);
  await expect(page.getByTestId('event-feed-list')).toBeHidden();
  await expect(page.getByTestId('hq-open-all')).toBeHidden();
});

test('HQ and Events open one at a time as sheets', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('event-feed-toggle').tap();
  await expect(page.getByTestId('event-feed-list')).toBeVisible();
  await expect(page.getByTestId('hq-panel')).toBeHidden();
  await page.getByTestId('event-feed-toggle').tap();
  await page.getByTestId('hq-toggle').tap();
  await expect(page.getByTestId('hq-open-all')).toBeVisible();
  await expect(page.getByTestId('event-feed')).toBeHidden();
});

test('the CEO proposals panel opens as a sheet that fits 390 px', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('hq-proposals').tap();
  const panel = page.getByTestId('proposals-panel');
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  // A bottom sheet: it ends at the bottom of the viewport (iPhone 14 in Playwright is 390x664).
  const viewport = page.viewportSize()!;
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(viewport.height - 1);
  const approve = await page.getByTestId('proposal-approve').first().boundingBox();
  expect(approve!.height).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('the needs-you prompt answers to a tap', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  const prompt = page.getByTestId('needsyou-prompt');
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await prompt.locator('.ge-needsyou-rung').first().tap();
  await expect(prompt).toBeHidden();
});
