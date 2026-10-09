import { expect, test } from '@playwright/test';

// The whole town at 1280x720, for the owner's sign-off next to docs/visual/town-v2-plan.png.
test.use({ viewport: { width: 1280, height: 720 } });

test('?fixture=greybox frames the whole town of streets at 1280x720', async ({
  page,
}, testInfo) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 10);
  expect(await page.evaluate(() => window.__genesis.town.roads)).toBeGreaterThan(5);
  // HQ is on the town's bottom-left (south-west) corner, as in the plan; the camera looks from
  // the south-east, so that corner is the left of the screen, left of every factory.
  const hq = await page.evaluate(() => window.__genesis.hqScreen());
  expect(hq).not.toBeNull();
  expect(hq!.x).toBeLessThan(1280 / 2);
  const factories = await page.evaluate(() =>
    window.__genesis.world.factories.map((f) => window.__genesis.factoryScreen(f.id)),
  );
  for (const f of factories) expect(hq!.x).toBeLessThan(f!.x);
  await testInfo.attach('town-v2-1280x720', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
