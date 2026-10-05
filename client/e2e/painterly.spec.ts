import { expect, test } from '@playwright/test';

// View the test scene by hand at /?scene=test (add &quality=low or &fx=off).
for (const quality of ['high', 'low'] as const) {
  test(`test scene renders at ${quality} quality with a clean console`, async ({ page }) => {
    const problems: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error' && msg.type() !== 'warning') return;
      const text = msg.text();
      // Driver perf notes (screenshots read pixels back) and the event feed, which needs a backend.
      if (/GL Driver Message|WebSocket connection/.test(text)) return;
      problems.push(text);
    });
    page.on('pageerror', (err) => problems.push(err.message));

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`/?scene=test&quality=${quality}`);
    await page.waitForFunction(() => window.__genesis?.fps > 0);
    await page.waitForTimeout(1500);

    expect(await page.evaluate(() => window.__genesis.quality)).toBe(quality);
    await page.screenshot({
      path: `../docs/visual/screenshots/71-painterly-${quality}.png`,
    });
    const fps = await page.evaluate(() => window.__genesis.fps);
    console.log(`painterly ${quality}: ${fps} fps at 1920x1080`);
    expect(problems).toEqual([]);
  });
}
