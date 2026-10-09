import { expect, test } from '@playwright/test';

// Runs in the `webkit-iphone` project (devices['iPhone 14']): the town as the phone shows it.
test('?fixture=greybox shows the town of streets on the phone', async ({ page }, testInfo) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 10);
  // The streets are drawn, not one straight road.
  expect(await page.evaluate(() => window.__genesis.town.roads)).toBeGreaterThan(5);
  // The phone starts on HQ at its place in the town: HQ is near the middle of the screen.
  const hq = await page.evaluate(() => window.__genesis.hqScreen());
  const view = page.viewportSize()!;
  expect(hq).not.toBeNull();
  expect(Math.abs(hq!.x - view.width / 2)).toBeLessThan(view.width / 4);
  expect(Math.abs(hq!.y - view.height / 2)).toBeLessThan(view.height / 4);
  await testInfo.attach('town-v2-phone', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
