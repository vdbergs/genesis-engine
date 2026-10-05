import { expect, test, type Page } from '@playwright/test';

const WORKER_SUMMARY = /Writing the world state types for issue #42/;

/** Right-click the first factory building where it is drawn. */
async function openByRightClick(page: Page): Promise<void> {
  const at = await page.evaluate(() =>
    window.__genesis.factoryScreen(window.__genesis.world.factories[0]!.id),
  );
  if (!at) throw new Error('factory is not on screen');
  await page.mouse.click(at.x, at.y, { button: 'right' });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
});

test('right-click opens the panel with the agent, no browser menu, Esc closes and returns focus', async ({
  page,
}) => {
  let nativeMenuPrevented = true;
  await page.evaluate(() => {
    window.addEventListener('contextmenu', (e) => {
      (window as unknown as { __menuPrevented: boolean }).__menuPrevented = e.defaultPrevented;
    });
  });
  await openByRightClick(page);
  nativeMenuPrevented = await page.evaluate(
    () => (window as unknown as { __menuPrevented: boolean }).__menuPrevented,
  );
  expect(nativeMenuPrevented).toBe(true);

  await expect(page.getByTestId('agent-panel')).toBeFocused();
  await expect(page.getByTestId('agent-panel-title')).toContainText('worker-1');
  await expect(page.getByTestId('agent-role')).toHaveText('Worker');
  await expect(page.getByTestId('agent-model')).toHaveText('muse');
  await expect(page.getByTestId('agent-issue')).toHaveText('Issue #42');
  await expect(page.getByTestId('agent-summary')).toHaveText(WORKER_SUMMARY);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('agent-panel')).toBeHidden();
  await expect(page.getByTestId('world-canvas')).toBeFocused();
});

test('keyboard path: arrows pick a factory, Enter opens, tabs switch agent, Esc closes', async ({
  page,
}) => {
  await page.getByTestId('world-canvas').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => window.__genesis.selected)).not.toBeNull();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('agent-panel')).toBeVisible();
  await expect(page.getByTestId('agent-summary')).toHaveText(WORKER_SUMMARY);

  await page.getByTestId('agent-tab').filter({ hasText: 'reviewer-1' }).click();
  await expect(page.getByTestId('agent-role')).toHaveText('Reviewer');
  await expect(page.getByTestId('agent-summary')).toContainText('issue #41');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('agent-panel')).toBeHidden();
  await expect(page.getByTestId('world-canvas')).toBeFocused();

  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('agent-panel')).toBeVisible();
  await page.getByTestId('agent-panel-close').click();
  await expect(page.getByTestId('agent-panel')).toBeHidden();
});
