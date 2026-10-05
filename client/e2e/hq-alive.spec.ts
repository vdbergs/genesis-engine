import { expect, test, type Page } from '@playwright/test';

const hqState = (page: Page) => page.evaluate(() => window.__genesis.hq);
const shot = (name: string) => `../docs/visual/screenshots/hq-${name}.png`;

test('quiet: idle CEO, green gauge, baler running', async ({ page }) => {
  await page.goto('/?fixture=quiet');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  expect(await hqState(page)).toEqual({ ceo: 'idle', baler: true, gauge: 'green' });
  await page.screenshot({ path: shot('quiet-idle-green-baler-running') });
});

test('busy: amber gauge, CEO rings on the alert, then texts about a Needs-you factory', async ({
  page,
}) => {
  await page.goto('/?fixture=busy');
  await expect.poll(async () => (await hqState(page)).ceo, { timeout: 5000 }).toBe('ringing');
  expect((await hqState(page)).gauge).toBe('amber');
  await page.screenshot({ path: shot('busy-ringing-amber') });
  await expect.poll(async () => (await hqState(page)).ceo, { timeout: 20000 }).toBe('texting');
  await page.screenshot({ path: shot('busy-texting') });
});

test('limit: red gauge, CEO waiting with the phone out, baler stops when the proxy goes down', async ({
  page,
}) => {
  await page.goto('/?fixture=limit');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  expect(await hqState(page)).toEqual({ ceo: 'phone-out', baler: true, gauge: 'red' });
  await page.screenshot({ path: shot('limit-phone-out-red') });
  await expect.poll(async () => (await hqState(page)).baler, { timeout: 12000 }).toBe(false);
  await page.screenshot({ path: shot('limit-baler-stopped') });
});

test('switching fixtures does not leak geometries', async ({ page }) => {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  await page.goto('/?fixture=limit');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  const first = await page.evaluate(() => window.__genesis.geometries);
  await page.goto('/?fixture=busy');
  await page.goto('/?fixture=limit');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  expect(await page.evaluate(() => window.__genesis.geometries)).toBeLessThanOrEqual(first + 5);
});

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
