import { expect, test } from '@playwright/test';

test('an amber usage_alert shows a labelled toast that Escape dismisses without stealing focus', async ({
  page,
}) => {
  await page.goto('/?fixture=busy');
  const toast = page.getByTestId('alert-toast');
  await expect(toast).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('alert-toast-level')).toHaveText('Heads up:');
  await expect(page.getByTestId('alert-toast-text')).toContainText('30%');
  const focusInToast = await page.evaluate(() =>
    document.querySelector('[data-testid="alert-toast"]')?.contains(document.activeElement),
  );
  expect(focusInToast).toBe(false);
  await page.keyboard.press('Escape');
  await expect(toast).toBeHidden();
});

test('the toast Dismiss button is reachable by keyboard', async ({ page }) => {
  await page.goto('/?fixture=busy');
  const dismiss = page.getByTestId('alert-toast-dismiss');
  await expect(dismiss).toBeVisible({ timeout: 5000 });
  await dismiss.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('alert-toast')).toBeHidden();
});
