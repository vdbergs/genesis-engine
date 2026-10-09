import { expect, test } from '@playwright/test';
import { stopAndCross } from './town-v2-stop';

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
    body: await page.screenshot({ path: '../docs/visual/screenshots/town-v2-1280x720.png' }),
    contentType: 'image/png',
  });
});

test('a car stops at a stop sign, then crosses', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await stopAndCross(page, testInfo, '1280x720');
});

test('default view shows every building with no fog over it', async ({ page }, testInfo) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.waitForFunction(() => window.__genesis.frames > 10);
  const { view, points } = await page.evaluate(() => ({
    view: window.__genesis.view,
    points: [
      window.__genesis.hqScreen(),
      ...window.__genesis.world.factories.map((f) => window.__genesis.factoryScreen(f.id)),
    ],
  }));
  for (const p of points) {
    expect(p).not.toBeNull();
    expect(p!.x).toBeGreaterThan(0);
    expect(p!.x).toBeLessThan(1280);
    expect(p!.y).toBeGreaterThan(0);
    expect(p!.y).toBeLessThan(720);
  }
  expect(view.fogNear).toBeGreaterThan(view.distance);
  await testInfo.attach('town-v2-default-no-fog', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('zoomed fully out the ground edge stays beyond the fog', async ({ page }, testInfo) => {
  await page.goto('/?fixture=greybox');
  await page.waitForFunction(() => window.__genesis?.factories === 4);
  await page.mouse.move(640, 360);
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
  const view = await page.evaluate(() => window.__genesis.view);
  expect(view.groundRadius).toBeGreaterThan(view.fogFar);
  expect(view.cameraFar).toBeGreaterThan(view.fogFar);
  await testInfo.attach('town-v2-zoomed-out', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
