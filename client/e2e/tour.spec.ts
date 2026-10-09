import { expect, test, type Page } from '@playwright/test';
import { MECHANICS, TOUR_STEPS } from '../src/tour/tour';
import { START_CAPTION, stepCaption } from '../src/tour/captions';

const expected = TOUR_STEPS.map((s) => stepCaption(s)).filter((c, i, all) => all[i - 1] !== c);

const caption = (page: Page) => page.getByTestId('tour-caption');

const counts = (page: Page) =>
  page.evaluate(() => ({ events: window.__genesis.world.events.length, mechanics: window.__genesis.world.mechanics.length }));

test('?tour plays every step in order with its caption and ends with sign-off buttons', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  const seen: string[] = [];
  await page.exposeFunction('tourSeen', (text: string) => seen.push(text));
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const watch = (): void => {
        const node = document.querySelector('[data-testid="tour-caption"]');
        if (!node) return void setTimeout(watch, 10);
        const report = (): void => void (window as unknown as { tourSeen(t: string): void }).tourSeen(node.textContent ?? '');
        report();
        new MutationObserver(report).observe(node, { childList: true, characterData: true, subtree: true });
      };
      watch();
    });
  });
  await page.goto('/?tour&speed=16');

  await expect(page.getByTestId('tour-signoff')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('tour-not-yet')).toBeVisible();

  const distinct = seen.filter((c, i) => seen[i - 1] !== c && c !== START_CAPTION);
  // The last caption is the end-of-tour one.
  expect(distinct.slice(0, -1)).toEqual(expected);
  const mechanics = await page.evaluate(() => window.__genesis.world.mechanics);
  expect([...mechanics].sort()).toEqual([...MECHANICS].sort());
  expect(errors).toEqual([]);
});

test('pause stops the world and resume carries on', async ({ page }) => {
  await page.goto('/?tour&speed=2');
  await page.waitForFunction(() => window.__genesis.world.mechanics.length >= 1);
  await page.getByTestId('tour-pause').click();
  await expect(page.getByTestId('tour-pause')).toHaveText('Resume');
  const before = await counts(page);
  const text = await caption(page).textContent();
  await page.waitForTimeout(2000);
  expect(await counts(page)).toEqual(before);
  expect(await caption(page).textContent()).toBe(text);
  await page.getByTestId('tour-pause').click();
  await expect(caption(page)).not.toHaveText(text ?? '', { timeout: 15_000 });
});

test('restart starts the tour over', async ({ page }) => {
  await page.goto('/?tour&speed=8');
  await page.waitForFunction(() => window.__genesis.world.mechanics.length >= 2);
  await page.getByTestId('tour-pause').click();
  await page.getByTestId('tour-restart').click();
  await expect(caption(page)).toHaveText(START_CAPTION);
  expect(await page.evaluate(() => window.__genesis.world.mechanics)).toEqual([]);
});
