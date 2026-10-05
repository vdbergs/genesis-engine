import { expect, test } from '@playwright/test';

test('talk to the CEO from HQ: the message shows, then the reply', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-ceo-chat').click();
  const panel = page.getByTestId('ceo-chat-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('ceo-chat-input')).toBeFocused();

  await page.getByTestId('ceo-chat-input').fill('What is going on?');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ceo-chat-user')).toHaveText('What is going on?');
  // Fixture mode has no CEO: the stand-in says how to reach the real one.
  await expect(page.getByTestId('ceo-chat-assistant')).toContainText('genesis serve');
  await expect(page.getByTestId('ceo-chat-input')).toHaveValue('');

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});
