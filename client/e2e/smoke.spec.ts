import { expect, test } from '@playwright/test';

test('renders the world canvas and keeps drawing frames', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');
  await expect(page.getByTestId('world-canvas')).toBeVisible();
  await expect(page.locator('#hud')).toBeAttached();

  await page.waitForFunction(() => window.__genesis?.frames > 0);
  const first = await page.evaluate(() => window.__genesis.frames);
  await page.waitForFunction((n) => window.__genesis.frames > n, first);

  const stats = await page.evaluate(() => window.__genesis);
  expect(stats.drawCalls).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('factory panel displays and is interactive', async ({ page }) => {
  await page.goto('/');

  // Factory panel should be visible
  const factoryPanel = page.locator('.factory-panel');
  await expect(factoryPanel).toBeVisible();

  // Should show factory name
  await expect(factoryPanel.locator('h3')).toContainText('critical-repo');

  // Should have toggle button (factory is closed in fixture, so it says "Open")
  const toggleBtn = factoryPanel.locator('button:has-text("Open Factory")');
  await expect(toggleBtn).toBeVisible();

  // Should have close panel button
  const closePanelBtn = factoryPanel.locator('button:has-text("Close Panel")');
  await expect(closePanelBtn).toBeVisible();
});

test('hq panel displays close all button', async ({ page }) => {
  await page.goto('/');

  // HQ panel should be visible
  const hqPanel = page.locator('.hq-panel');
  await expect(hqPanel).toBeVisible();

  // Should have Close All button
  const closeAllBtn = hqPanel.locator('button:has-text("Close All")');
  await expect(closeAllBtn).toBeVisible();

  // Should have Open All button
  const openAllBtn = hqPanel.locator('button:has-text("Open All")');
  await expect(openAllBtn).toBeVisible();
});

test('limit prompt appears when awaiting CEO', async ({ page }) => {
  await page.goto('/');

  // Wait for limit prompt to appear (fixture has awaitingCEO: true)
  const limitPrompt = page.locator('[role="dialog"]:has-text("Weekly Limit")');
  await expect(limitPrompt).toBeVisible();

  // Should show usage percentage
  await expect(limitPrompt).toContainText('50%');

  // Should have raise options
  const radios = limitPrompt.locator('input[type="radio"]');
  const count = await radios.count();
  expect(count).toBeGreaterThan(0);

  // Should have Raise Limit button
  const raiseBtn = limitPrompt.locator('button:has-text("Raise Limit")');
  await expect(raiseBtn).toBeVisible();
});

test('dialog closes with Escape key', async ({ page }) => {
  await page.goto('/');

  // Wait for limit prompt
  const limitPrompt = page.locator('[role="dialog"]');
  await expect(limitPrompt).toBeVisible();

  // Get initial display value
  const displayBefore = await limitPrompt.evaluate((el) => window.getComputedStyle(el).display);
  expect(displayBefore).not.toBe('none');

  // Press Escape
  await page.keyboard.press('Escape');

  // Wait a bit for the display to change
  await page.waitForTimeout(100);

  // Dialog should be hidden
  const displayAfter = await limitPrompt.evaluate((el) => window.getComputedStyle(el).display);
  expect(displayAfter).toBe('none');
});
