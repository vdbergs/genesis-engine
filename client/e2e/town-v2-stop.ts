import { expect, type Page, type TestInfo } from '@playwright/test';

// The plane's cargo truck drives the cargo road across the north street and stops at the crossing's
// stop sign before it crosses. Saves screenshots of it approaching, stopped and crossing, for the
// owner's sign-off: into docs/visual/screenshots and the test's output folder, and on the report.
export async function stopAndCross(page: Page, testInfo: TestInfo, size: string): Promise<void> {
  await page.goto('/?fixture=busy');
  await page.waitForFunction(() => window.__genesis?.warehouse.crates === 1);
  await page.waitForFunction(() => window.__genesis.frames > 10);
  // A flight sends the cargo truck from the warehouse to the apron.
  await page.evaluate(() => {
    window.__genesis.applyEvent({
      kind: 'flight',
      factory: 'local',
      flight: 1,
      status: 'shipped',
      items: 1,
      timestamp: Date.now() + 1000,
    });
  });

  const shot = async (step: string): Promise<void> => {
    const name = `town-v2-stop-${step}-${size}.png`;
    const body = await page.screenshot({ path: `../docs/visual/screenshots/${name}` });
    await page.screenshot({ path: testInfo.outputPath(name) });
    await testInfo.attach(name, { body, contentType: 'image/png' });
  };
  const car = async (): Promise<{ x: number; z: number } | null> =>
    page.evaluate(() => window.__genesis.cars.find((c) => c.id === 'cargo-truck') ?? null);
  await expect.poll(car, { timeout: 15_000 }).not.toBeNull();

  // Centre the camera close on the cargo road's crossing with the north street (z = -29.4), so the
  // truck is in frame at every size.
  const start = (await car())!;
  await page.evaluate((x) => window.__genesis.lookAt(x, -32, 45), start.x);

  // Only a stop between moving and moving again counts (not the truck waiting to leave).
  let last = start;
  let moved = false;
  let stillSince: number | null = null;
  let stoppedShot = false;
  let held = 0;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(100);
    const now = await car();
    expect(now, 'the car arrived without stopping').not.toBeNull();
    const still = Math.hypot(now!.x - last.x, now!.z - last.z) < 1e-6;
    last = now!;
    if (!still) {
      if (stillSince !== null) held = Date.now() - stillSince;
      if (!moved) await shot('1-approaching');
      moved = true;
      stillSince = null;
      if (stoppedShot && held >= 800) break;
      stoppedShot = false;
      continue;
    }
    if (!moved) continue;
    stillSince ??= Date.now();
    if (!stoppedShot && Date.now() - stillSince >= 300) {
      await shot('2-stopped');
      stoppedShot = true;
    }
  }
  expect(held, 'the car held at the stop line, then crossed').toBeGreaterThanOrEqual(800);
  // Let it drive into the crossing so the last shot shows it on its way.
  await page.waitForTimeout(700);
  await shot('3-crossing');
}
