import { expect, test } from '@playwright/test';

test('Staff opens from HQ: working cards, and a member’s live terminal', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?style=painterly&fixture=busy');
  await page.waitForFunction(() => window.__genesis?.factories > 0);
  await page.getByTestId('hq-staff').click();
  const panel = page.getByTestId('staff-panel');
  await expect(panel).toBeVisible();

  // The fixture crew: every role at work, counted in the header.
  await expect(page.getByTestId('staff-counts')).toHaveText('9 tickets: 1 planner · 1 plan reviewer · 4 workers · 1 reviewer · 1 critic · 1 qa');
  await expect(page.getByTestId('staff-working').locator('.ge-staff-card')).toHaveCount(9);
  const qaCard = page.getByTestId('staff-card-s-109');
  await expect(qaCard.getByTestId('staff-role')).toHaveText('QA');
  const card = page.getByTestId('staff-card-s-102');
  await expect(card.getByTestId('staff-role')).toHaveText('Worker');
  await expect(card.getByTestId('staff-model')).toHaveText('sonnet');
  await expect(card.getByTestId('staff-ticket')).toHaveText('#233 Board panel in the web view');
  await expect(card.getByTestId('staff-last-line')).not.toBeEmpty();

  // Recently finished sits behind a toggle.
  await expect(page.getByTestId('staff-recent-list')).toBeHidden();
  await page.getByTestId('staff-recent-toggle').click();
  await expect(page.getByTestId('staff-card-s-99').getByTestId('staff-outcome')).toHaveText('approved');

  // A card opens the terminal; new lines keep arriving while it is open.
  await card.click();
  const detail = page.getByTestId('staff-detail');
  await expect(detail).toBeVisible();
  await expect(page.getByTestId('staff-detail-title')).toHaveText('Worker on #233');
  await expect(page.getByTestId('staff-fact-model')).toHaveText('sonnet');
  const terminal = page.getByTestId('staff-terminal');
  await expect(terminal).toBeVisible();
  const lines = terminal.getByTestId('staff-line');
  await expect(lines.first()).toBeVisible();
  const before = await lines.count();
  await expect.poll(() => lines.count(), { timeout: 10_000 }).toBeGreaterThan(before);
  await expect(terminal.locator('[data-kind="tool"]').first()).toHaveText(/^\$ /);

  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(panel).toBeVisible();
  await page.getByTestId('staff-close').click();
  await expect(panel).toBeHidden();
});
