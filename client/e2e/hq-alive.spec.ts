import { expect, test, type Page } from '@playwright/test';

const hqState = (page: Page) => page.evaluate(() => window.__genesis.hq);
const shot = (name: string) => `../docs/visual/screenshots/hq-${name}.png`;
// Fixture states last a few seconds per loop; poll often and wait up to a loop and a bit.
const poll = { timeout: 25_000, intervals: [250] };

const balerBecomes = (page: Page, running: boolean) =>
  expect.poll(async () => (await hqState(page)).baler, poll).toBe(running);

test('quiet: idle CEO, green gauge, baler running', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=quiet');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  expect(await hqState(page)).toEqual({ ceo: 'idle', baler: true, gauge: 'green' });
  await page.screenshot({ path: shot('quiet-idle-green-baler-running') });
});

test('busy: amber gauge, CEO rings on the alert, then texts about a Needs-you factory', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/?style=painterly&fixture=busy');
  await expect.poll(async () => (await hqState(page)).ceo, poll).toBe('ringing');
  expect((await hqState(page)).gauge).toBe('amber');
  await page.screenshot({ path: shot('busy-ringing-amber') });
  await expect.poll(async () => (await hqState(page)).ceo, poll).toBe('texting');
  await page.screenshot({ path: shot('busy-texting') });
});

test('limit: red gauge, CEO waiting with the phone out, baler stops when the proxy goes down', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/?style=painterly&fixture=limit');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  expect(await hqState(page)).toMatchObject({ ceo: 'phone-out', gauge: 'red' });
  await page.screenshot({ path: shot('limit-phone-out-red') });
  await balerBecomes(page, false);
  expect((await page.evaluate(() => window.__genesis.world)).proxyHealthy).toBe(false);
  await page.screenshot({ path: shot('limit-baler-stopped') });
  // The loop resets to the snapshot, where the proxy is healthy again.
  await balerBecomes(page, true);
});

// @endurance: a leak check over many fixture loops (about 60 s); the flight runs it, tickets' checks skip it.
test('looping fixture state in one page does not leak geometries @endurance', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?style=painterly&fixture=limit');
  await page.waitForFunction(() => window.__genesis?.fps > 0);
  // Three loops first, so every bale has been drawn once (the last takes about two
  // loops to appear); then compare across two more.
  for (let i = 0; i < 3; i++) {
    await balerBecomes(page, false);
    await balerBecomes(page, true);
  }
  const before = await page.evaluate(() => window.__genesis.geometries);
  for (let i = 0; i < 2; i++) {
    await balerBecomes(page, false);
    await balerBecomes(page, true);
  }
  expect(await page.evaluate(() => window.__genesis.geometries)).toBeLessThanOrEqual(before);
});

test('an amber usage_alert shows a labelled toast that Escape dismisses without stealing focus', async ({
  page,
}) => {
  await page.goto('/?style=painterly&fixture=busy');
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

test('a dismissed toast stays dismissed when the fixture loop replays the alert', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/?style=painterly&fixture=busy');
  const dismiss = page.getByTestId('alert-toast-dismiss');
  await expect(dismiss).toBeVisible({ timeout: 5000 });
  await dismiss.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('alert-toast')).toBeHidden();
  const latestAlertAt = () =>
    page.evaluate(() =>
      Math.max(
        0,
        ...window.__genesis.world.events.flatMap((e) =>
          e.kind === 'usage_alert' ? [e.timestamp] : [],
        ),
      ),
    );
  const first = await latestAlertAt();
  // The next loop resets the feed and emits the same alert again.
  await expect.poll(latestAlertAt, poll).toBeGreaterThan(first);
  await expect(page.getByTestId('alert-toast')).toBeHidden();
});
