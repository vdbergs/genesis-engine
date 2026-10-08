import { expect, test, type Page } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('the page loads and the HUD shows usage', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await expect(page.getByTestId('resource-bar')).toBeVisible();
  await expect(page.getByTestId('meter-weekly-track')).toHaveAttribute('aria-valuenow', '38');
  // Savings come from Headroom (#185); in a fixture there is no proxy, so it reads "no data".
  await expect(page.getByTestId('savings-item')).toBeVisible();
  await expect(page.getByTestId('savings-value')).not.toBeEmpty();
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

test('the legend does not cover the top bar or launchers', async ({ page }) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  const clear = async () => {
    // --ge-launch-bottom is published asynchronously; wait until the legend is under the launchers.
    await expect
      .poll(async () => {
        const legend = await box(page, 'legend-panel');
        const launcher = await box(page, 'hq-controls');
        return legend.y >= launcher.y + launcher.height - 1;
      })
      .toBe(true);
    const legend = await box(page, 'legend-panel');
    for (const id of ['resource-bar', 'hq-controls', 'references-open']) {
      expect(overlaps(legend, await box(page, id)), `legend overlaps ${id}`).toBe(false);
    }
    const viewport = page.viewportSize()!;
    expect(legend.x).toBeGreaterThanOrEqual(0);
    expect(legend.y).toBeGreaterThanOrEqual(0);
    expect(legend.x + legend.width).toBeLessThanOrEqual(viewport.width);
    expect(legend.y + legend.height).toBeLessThanOrEqual(viewport.height);
    for (const id of ['hq-panel', 'event-feed']) {
      expect(overlaps(legend, await box(page, id)), `legend overlaps ${id}`).toBe(false);
    }
  };
  await clear();
  await page.getByTestId('legend-toggle').click();
  await clear();
  await page.setViewportSize({ width: 844, height: 390 });
  await clear();
  await page.getByTestId('legend-toggle').click();
  await clear();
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

test('the CEO chat opens as a sheet and its input stays above the keyboard', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('hq-ceo-chat').tap();
  const panel = page.getByTestId('ceo-chat-panel');
  await expect(panel).toBeVisible();
  const viewport = page.viewportSize()!;
  const box = await panel.boundingBox();
  // A bottom sheet: full width, ending at the bottom of the screen.
  expect(box!.x).toBeLessThanOrEqual(1);
  expect(box!.width).toBeGreaterThanOrEqual(viewport.width - 1);
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(viewport.height - 1);
  const input = page.getByTestId('ceo-chat-input');
  expect((await input.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByTestId('ceo-chat-send').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalOverflow(page)).toBe(true);

  // The on-screen keyboard covers the bottom 300 px: the visual viewport shrinks.
  const visibleBottom = viewport.height - 300;
  await page.evaluate((height) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => height });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
    vv.dispatchEvent(new Event('resize'));
  }, visibleBottom);
  await expect
    .poll(async () => {
      const b = (await input.boundingBox())!;
      return b.y + b.height;
    })
    .toBeLessThanOrEqual(visibleBottom);
  const lifted = (await panel.boundingBox())!;
  expect(lifted.y).toBeGreaterThanOrEqual(0);
  expect(await noHorizontalOverflow(page)).toBe(true);

  await input.fill('Plan the Ollama routing work');
  await page.getByTestId('ceo-chat-send').tap();
  await expect(page.getByTestId('ceo-chat-user')).toHaveText('Plan the Ollama routing work');
  await expect(page.getByTestId('ceo-chat-assistant')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.getByTestId('ceo-chat-close').tap();
  await expect(panel).toBeHidden();
});
