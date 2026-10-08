import { expect, test, type Page } from '@playwright/test';

/**
 * Press `key` (Tab or Shift+Tab) until the first element with `testid` has focus, the way a
 * keyboard user gets there.
 */
async function tabTo(page: Page, testid: string, key = 'Tab', max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    const there = await page.evaluate(
      (id) => document.querySelector(`[data-testid="${id}"]`) === document.activeElement,
      testid,
    );
    if (there) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${testid}`);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('open a factory panel from the list, toggle Close and confirm Close all, keyboard only', async ({
  page,
}) => {
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);

  const item = page.getByTestId('factory-list-item').first();
  // The factory list is last in the tab order, so Shift+Tab from the page reaches it first.
  await tabTo(page, 'factory-list-item', 'Shift+Tab');
  // Label in name: the button's accessible name is its visible text.
  await expect(item).toHaveAccessibleName((await item.innerText()).trim());
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('factory-panel');
  await expect(panel).toBeFocused();
  await expect(panel).toHaveAttribute('aria-modal', 'true');
  await expect(panel).toHaveAccessibleName(/\S/);
  await expect(page.getByTestId('factory-repo')).not.toBeEmpty();
  await expect(page.getByTestId('factory-switch')).toBeChecked();

  await page.screenshot({ path: 'test-results/factory-panel.png' });
  // Tab stays inside the panel: from the switch it wraps round to the close button.
  const toggle = page.getByTestId('factory-switch');
  await tabTo(page, 'factory-switch', 'Tab', 5);
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('factory-close-panel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('factory-status')).toHaveText('Closed');

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(item).toBeFocused();

  const closeAll = page.getByTestId('hq-close-all');
  await tabTo(page, 'hq-close-all', 'Shift+Tab', 8);
  await page.keyboard.press('Enter');
  const confirm = page.getByTestId('hq-confirm');
  await expect(confirm).toBeVisible();
  await expect(page.getByTestId('hq-confirm-no')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('hq-confirm-yes')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('hq-confirm-no')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(confirm).toBeHidden();
  await expect(closeAll).toBeFocused();
  await expect(item).toContainText('closed');
});

test('the limit prompt offers raise options and applies one from the keyboard', async ({
  page,
}) => {
  await page.goto('/?style=painterly&fixture=limit');
  const prompt = page.getByTestId('limit-prompt');
  await expect(prompt).toBeVisible();
  await expect(page.getByTestId('limit-keep-closed')).toBeVisible();
  await expect(page.getByTestId('limit-raise-60')).toBeFocused();
  await page.screenshot({ path: 'test-results/limit-prompt.png' });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(prompt).toBeHidden();
});

test('the needs-you prompt answers to a real mouse click', async ({ page }) => {
  await page.goto('/?style=painterly&fixture=busy');
  const prompt = page.getByTestId('needsyou-prompt');
  // The busy fixture escalates issue #39 to needs-you after 17 s.
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  const rung = prompt.locator('.ge-needsyou-rung').first();
  const box = await rung.boundingBox();
  // A real click at the button's centre: it must land on the button, not the world behind it.
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('.ge-needsyou-rung') !== null,
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
  );
  expect(hit).toBe(true);
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(prompt).toBeHidden();
});
