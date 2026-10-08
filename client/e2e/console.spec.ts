import { expect, test } from '@playwright/test';

const FACTORY = 'owner/busy-repo';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  // Each test starts from the shipped fixture config, not an earlier test's save.
  await page.evaluate(() => localStorage.removeItem('genesis.fixture-config'));
  await page.reload();
});

test('opens from the HQ button and Shift+M, and Esc returns focus', async ({ page }) => {
  await page.getByTestId('console-open').click();
  await expect(page.getByTestId('manager-console')).toBeVisible();
  await expect(page.getByTestId('console-field-roles.worker.model')).toHaveValue('haiku');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('manager-console')).toBeHidden();
  await expect(page.getByTestId('console-open')).toBeFocused();

  await page.getByTestId('world-canvas').focus();
  await page.keyboard.press('Shift+M');
  await expect(page.getByTestId('manager-console')).toBeVisible();
});

test('a tier change shows what changes, saves, and survives a reload', async ({ page }) => {
  await page.getByTestId('console-open').click();
  await expect(page.getByTestId('console-no-changes')).toBeVisible();
  await expect(page.getByTestId('console-save')).toBeDisabled();

  await page.getByTestId(`console-tier-${FACTORY}-gold`).check();
  await expect(page.getByTestId('console-change')).toHaveCount(1);
  await expect(page.getByTestId('console-change')).toContainText('factories.owner/busy-repo.tier');
  await expect(page.getByTestId('console-change')).toContainText('(not set) → gold');
  await page.getByTestId('console-save').click();
  await expect(page.getByTestId('console-status')).toContainText('Saved');
  await expect(page.getByTestId('console-no-changes')).toBeVisible();

  await page.reload();
  await page.getByTestId('console-open').click();
  await expect(page.getByTestId(`console-tier-${FACTORY}-gold`)).toBeChecked();
});

test('Cancel discards edits', async ({ page }) => {
  await page.getByTestId('console-open').click();
  await page.getByTestId('console-field-roles.worker.model').selectOption('sonnet');
  await expect(page.getByTestId('console-change')).toHaveCount(1);
  await page.getByTestId('console-cancel').click();
  await expect(page.getByTestId('manager-console')).toBeHidden();
  await page.getByTestId('console-open').click();
  await expect(page.getByTestId('console-field-roles.worker.model')).toHaveValue('haiku');
});

test('Esc with unsaved changes asks before discarding', async ({ page }) => {
  await page.getByTestId('console-open').click();
  await page.getByTestId('console-field-roles.worker.model').selectOption('sonnet');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('manager-console')).toBeVisible();
  await expect(page.getByTestId('console-status')).toContainText('Press Esc again');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('manager-console')).toBeHidden();
});

test('an invalid weekly limit shows its error next to the field, and nothing is saved', async ({
  page,
}) => {
  await page.getByTestId('console-open').click();
  const weekly = page.getByTestId('console-field-usage.weekly_limit_default');
  await weekly.fill('150');
  await page.getByTestId('console-save').click();
  const error = page.getByTestId('console-error-usage.weekly_limit_default');
  await expect(error).toBeVisible();
  await expect(error).toContainText('above the highest limit');
  await expect(weekly).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('console-error-summary')).toContainText('Not saved');

  // Fixing the value clears the error.
  await weekly.fill('50');
  await expect(error).toBeHidden();
  await expect(page.getByTestId('console-no-changes')).toBeVisible();
});

test('a weekly limit above the plan needs the explicit-raise box', async ({ page }) => {
  await page.getByTestId('console-open').click();
  await expect(page.getByTestId('console-explicit-raise')).toBeHidden();
  await page.getByTestId('console-field-usage.weekly_limit_default').fill('70');
  await expect(page.getByTestId('console-explicit-raise')).toBeVisible();
  await page.getByTestId('console-save').click();
  await expect(page.getByTestId('console-error-usage.weekly_limit_default')).toContainText(
    'explicit raise',
  );

  await page.getByTestId('console-explicit-raise').check();
  await page.getByTestId('console-save').click();
  await expect(page.getByTestId('console-status')).toContainText('Saved');
});

test('Bronze never offers Opus, and the ladder view follows the tier settings', async ({
  page,
}) => {
  await page.getByTestId('console-open').click();
  for (const slot of ['critic.model', 'reviewer.model', 'max_rung']) {
    const options = await page
      .getByTestId(`console-field-tiers.bronze.${slot}`)
      .locator('option')
      .allTextContents();
    expect(options.length).toBeGreaterThan(1);
    expect(options.join(' ')).not.toMatch(/opus/);
  }
  // Silver can still pick it.
  const silver = await page
    .getByTestId('console-field-tiers.silver.critic.model')
    .locator('option')
    .allTextContents();
  expect(silver.join(' ')).toMatch(/opus/);

  await expect(page.getByTestId('console-ladder-tier-bronze')).toHaveText(
    'Bronze: haiku → sonnet → Needs you',
  );
  await expect(page.getByTestId('console-ladder-tier-gold')).toHaveText('Gold: opus → Needs you');
});

test('works by keyboard: Tab stays inside, focus is visible, Enter-free radio change', async ({
  page,
}) => {
  // 80 Tab presses take about 30 s on a loaded machine, right at the default timeout.
  test.setTimeout(90_000);
  // The quiet fixture: busy escalates an issue after 17 s, and the needs-you prompt
  // then rightly opens on top of the console and takes focus.
  await page.goto('/?style=painterly&fixture=quiet');
  await page.getByTestId('console-open').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('manager-console')).toBeFocused();
  // Tab through the whole dialog a few times: focus never leaves it.
  for (let i = 0; i < 80; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(
      () => !!document.activeElement?.closest('[data-testid="manager-console"]'),
    );
    expect(inside).toBe(true);
  }
  // A focused control has a visible outline.
  await page.getByTestId('console-field-roles.worker.model').focus();
  const outline = await page
    .getByTestId('console-field-roles.worker.model')
    .evaluate((n) => getComputedStyle(n).outlineStyle);
  expect(outline).not.toBe('none');
});

test('fits at 1280x720 and 1920x1080', async ({ page }) => {
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await page.getByTestId('console-open').click();
    const box = await page.getByTestId('manager-console').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
    await expect(page.getByTestId('console-save')).toBeInViewport();
    await page.getByTestId('console-cancel').click();
  }
});
