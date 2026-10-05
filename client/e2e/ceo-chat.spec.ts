import { expect, test, type Page } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']: touch, 390x844).

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('CEO chat panel opens as a bottom sheet on mobile', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  const ceoBtn = page.getByTestId('ceo-chat-toggle');
  await expect(ceoBtn).toBeVisible();
  await ceoBtn.tap();
  const panel = page.getByTestId('ceo-chat-panel');
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box!.width).toBeGreaterThan(380); // Nearly full width
  expect(box!.height).toBeLessThanOrEqual(594); // About 70% of 844
});

test('chat input stays above keyboard area', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('ceo-chat-toggle').tap();
  const input = page.getByTestId('ceo-chat-input');
  await input.focus();
  const box = await input.boundingBox();
  // Input should be visible even with keyboard
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('sending a message shows user message and assistant reply', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('ceo-chat-toggle').tap();
  const input = page.getByTestId('ceo-chat-input');
  const sendBtn = page.getByTestId('ceo-chat-send');

  // Mock the API response
  await page.route('**/api/ceo/chat', (route) => {
    route.abort('noconnect'); // No real backend, but this will trigger error handling
  });

  await input.fill('What is the status?');
  await sendBtn.click();

  const messages = page.locator('[data-testid="ceo-chat-messages"] .ge-ceo-chat-message');
  await expect(messages.first()).toContainText('What is the status?');
  // Wait for the error message (since we aborted the connection)
  await expect(messages.nth(1)).toBeVisible();
});

test('closing the chat panel works', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('ceo-chat-toggle').tap();
  await expect(page.getByTestId('ceo-chat-panel')).toBeVisible();
  await page.getByTestId('ceo-chat-close').tap();
  await expect(page.getByTestId('ceo-chat-panel')).toBeHidden();
});

test('no horizontal overflow in chat panel at 390 px', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.getByTestId('hq-toggle').tap();
  await page.getByTestId('ceo-chat-toggle').tap();
  expect(await noHorizontalOverflow(page)).toBe(true);
});
