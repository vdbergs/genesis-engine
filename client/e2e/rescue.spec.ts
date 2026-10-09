import { expect, test, type Page } from '@playwright/test';

const visits = (page: Page) => page.evaluate(() => window.__genesis.visits);
const tidying = (page: Page) => page.evaluate(() => window.__genesis.tidying);
const kinds = async (page: Page) => (await visits(page)).map((v) => v.kind).sort();

// The rescue fixture loops every minute; poll for each state well inside that.
const poll = { timeout: 50_000, intervals: [250] };

// @endurance: plays the whole rescue out (about 50 s); the flight runs it, tickets' checks skip it.
test('rescue: senior, chief and crew appear, work and leave @endurance', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/?style=painterly&fixture=rescue');
  await page.waitForFunction(() => window.__genesis?.fps > 0);

  await expect.poll(() => kinds(page), poll).toContain('senior');
  await expect.poll(() => kinds(page), poll).toEqual(['chief', 'senior']);

  // The worker compacts: the crew tidies the cluttered zone.
  await expect.poll(async () => (await tidying(page)).crew, poll).toBeGreaterThan(0);

  // The senior is sent home and walks back; the chief follows.
  await expect.poll(() => kinds(page), poll).toEqual(['chief']);
  await expect.poll(() => kinds(page), poll).toEqual([]);
  await expect.poll(async () => (await tidying(page)).crew, poll).toBe(0);
});

// @endurance: a leak check over 20 rounds (about 70 s); the flight runs it, tickets' checks skip it.
test('adding and removing rescues and factories 20 times leaves GPU counts where they began @endurance', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/?style=painterly&fixture=quiet');
  await page.waitForFunction(() => window.__genesis?.fps > 0);

  // Visitors walk home after they are dismissed; count once they have all gone. The
  // fixture's own events briefly add props, so take the least seen over a whole loop.
  const counts = async () => {
    await page.waitForFunction(() => window.__genesis.visits.length === 0, null, {
      timeout: 60_000,
    });
    return page.evaluate(async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      let geometries = Infinity;
      let textures = Infinity;
      for (const end = Date.now() + 13_000; Date.now() < end; await wait(100)) {
        geometries = Math.min(geometries, window.__genesis.geometries);
        textures = Math.min(textures, window.__genesis.textures);
      }
      return { geometries, textures };
    });
  };

  const cycle = (add: boolean) =>
    page.evaluate(async (add) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const base = structuredClone(window.__genesis.world);
      const [first] = base.factories;
      const zone = first?.zones[0];
      if (!first || !zone) throw new Error('fixture has no factory zone');
      const agent = (id: string, role: string) => ({
        id,
        role,
        model: 'sonnet',
        activity: 'compacting',
        currentIssue: 1,
        contextFill: 0.9,
      });
      const withVisitors = {
        ...first,
        zones: [
          {
            ...zone,
            agents: [
              ...zone.agents,
              agent('s', 'rescue-senior'),
              agent('c', 'rescue-chief'),
              agent('k', 'cleaning-crew'),
            ],
          },
        ],
      };
      const factories = add
        ? [withVisitors, { ...first, id: 'owner/extra', name: 'extra' }]
        : [first];
      window.__genesis.applySnapshot({
        schemaVersion: '1.0',
        generatedAt: Date.now(),
        hq: { usage: base.usage, proxyHealthy: base.proxyHealthy },
        factories,
        events: [],
      } as never);
      for (let i = 0; i < 5; i++) await frame();
    }, add);

  // Warm up first: shared geometry is created the first time each kind of visitor,
  // pose and level of detail appears, which takes a few rounds (43 -> 52, then flat).
  // A leak grows with every round; that is what the 20 rounds below check.
  for (let i = 0; i < 5; i++) {
    await cycle(true);
    await cycle(false);
  }
  const before = await counts();

  for (let i = 0; i < 20; i++) {
    await cycle(true);
    await cycle(false);
  }
  const after = await counts();
  expect(after.geometries).toBeLessThanOrEqual(before.geometries);
  expect(after.textures).toBeLessThanOrEqual(before.textures);
});
