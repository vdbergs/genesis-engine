import { expect, test } from '@playwright/test';

test('?fixture=greybox shows a collapsible legend with live counts', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  const panel = page.getByTestId('legend-panel');
  await expect(panel).toBeVisible();
  // Starts collapsed, so it covers nothing.
  await expect(panel).toHaveAttribute('data-collapsed', 'true');
  await expect(page.getByTestId('legend-list')).toBeHidden();

  await page.getByTestId('legend-toggle').click();
  await expect(page.getByTestId('legend-list')).toBeVisible();
  await expect(page.getByTestId('legend-count-factory')).toHaveText('4');
  await expect(page.getByTestId('legend-count-hq')).toHaveText('1');
  await page.getByTestId('legend-factory').hover();

  await page.getByTestId('legend-toggle').click();
  await expect(panel).toHaveAttribute('data-collapsed', 'true');
  await expect(page.getByTestId('legend-list')).toBeHidden();
  expect(errors).toEqual([]);
});
