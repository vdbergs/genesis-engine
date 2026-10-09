/** GET /api/town-layout: the layout snapshot the client and tests share. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import type { Factory } from '../world/types.js';
import { PLOT_IDS } from '../world/town.js';
import { buildTownLayout, townReachability, workerSlotIds, type TownLayout } from '../world/town-layout.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

describe('/api/town-layout', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let deps: ServeDependencies;

  const get = (path: string): Promise<Response> => fetch(`http://127.0.0.1:${port}${path}`);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-town-layout-'));
    const config = testConfig();
    deps = {
      config,
      factoryStore: new FactoryStore({ stateDir: dir }),
      eventLog: new EventLog({ stateDir: dir }),
      usageState: {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      },
      ladderConfig: { escalation: config.escalation, tiers: config.tiers, roles: config.roles, limits: config.limits } as LadderConfig,
      version: '0.1.0',
      eventPollMs: 0,
    };
    for (let attempt = 0; ; attempt += 1) {
      port = 20000 + Math.floor(Math.random() * 40000);
      server = new GenesisServer({ port, hostname: '127.0.0.1' }, deps);
      try {
        await server.start();
        break;
      } catch (error) {
        if (attempt >= 5) throw error;
      }
    }
  });

  afterEach(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists HQ, a factory per roster worker slot, the warehouse and the airstrip', async () => {
    const snapshot = (await (await get('/api/snapshot')).json()) as { factories: Factory[] };
    const res = await get('/api/town-layout');
    expect(res.status).toBe(200);
    const layout = (await res.json()) as TownLayout;
    const factories = layout.buildings.filter((b) => b.type === 'factory').map((b) => b.id);
    expect(factories.sort()).toEqual(workerSlotIds(snapshot.factories).sort());
    expect(layout.buildings.map((b) => b.type)).toEqual(
      expect.arrayContaining(['hq', 'warehouse', 'airstrip']),
    );
  });

  it('draws one block per worker on a roster with a known worker count', async () => {
    await server.stop();
    // Three factories on the roster, one line per ticket slot each: a factory block per line.
    const roster = ['owner/a', 'owner/b', 'owner/c'];
    server = new GenesisServer({ port, hostname: '127.0.0.1' }, { ...deps, factoryIds: roster });
    await server.start();
    const snapshot = (await (await get('/api/snapshot')).json()) as { factories: Factory[] };
    const workers = snapshot.factories.flatMap((f) => f.zones.flatMap((z) => z.agents)).filter((a) => a.role === 'worker');
    const lines = deps.config.caps?.max_concurrent_claude_sessions ?? 1;
    expect(workers).toHaveLength(3 * lines);
    const slots = workerSlotIds(snapshot.factories);
    const layout = (await (await get('/api/town-layout')).json()) as TownLayout;
    const blocks = layout.buildings.filter((b) => b.type === 'factory').map((b) => b.id);
    expect(blocks.sort()).toEqual(slots.sort());
    expect(layout).toEqual(buildTownLayout(slots));
  });

  it('?slots=4 returns four factory blocks, each with an id, type, position and size', async () => {
    const layout = (await (await get('/api/town-layout?slots=4')).json()) as TownLayout;
    expect(layout.buildings.filter((b) => b.type === 'factory')).toHaveLength(4);
    const types = layout.buildings.map((b) => b.type);
    for (const type of ['hq', 'warehouse', 'airstrip', 'gate', 'parking', 'plot']) expect(types).toContain(type);
    const buildingIds = layout.buildings.map((b) => b.id);
    for (const id of ['gate-a', 'gate-b', 'parking', ...PLOT_IDS]) expect(buildingIds).toContain(id);
    // Seven plots, and Lines 7 and 8 as spare plots while no line takes them.
    expect(layout.buildings.filter((b) => b.type === 'plot')).toHaveLength(9);
    expect(layout.streets.map((s) => s.id)).toEqual(
      expect.arrayContaining(['h1', 'h2', 'v1', 'v2', 'v3', 'cargo', 'airport', 'taxiway']),
    );
    expect(layout.crossings).toHaveLength(7);
    expect(layout.driveways.length).toBeGreaterThan(0);
    for (const id of ['gate-a', 'gate-b', 'parking', ...PLOT_IDS, 'warehouse', 'airstrip']) {
      expect(layout.roads.some((r) => r.from === id), id + ' has a road').toBe(true);
    }
    expect([...townReachability(layout)].sort()).toEqual([...buildingIds].sort());
    for (const b of layout.buildings) {
      expect(typeof b.id).toBe('string');
      expect(typeof b.type).toBe('string');
      expect(typeof b.position.x).toBe('number');
      expect(typeof b.position.z).toBe('number');
      expect(b.size.width).toBeGreaterThan(0);
      expect(b.size.depth).toBeGreaterThan(0);
    }
  });

  it("?prev= keeps a client's sticky slots, so both lay out the same town", async () => {
    const ids = ['slot-1', 'slot-2', 'slot-3', 'slot-4'];
    const previous = new Map([['slot-1', 20]]);
    const prev = encodeURIComponent(JSON.stringify(Object.fromEntries(previous)));
    const layout = (await (await get(`/api/town-layout?slots=4&prev=${prev}`)).json()) as TownLayout;
    expect(layout).toEqual(buildTownLayout(ids, previous));
    expect(layout).not.toEqual(buildTownLayout(ids));
  });

  it('?prev= drops bad slots and ignores malformed input', async () => {
    const bare = (await (await get('/api/town-layout?slots=4')).json()) as TownLayout;
    for (const prev of ['{"slot-1":-3,"slot-2":1.5,"slot-3":1e12,"slot-4":"7","nope":2}', 'not json', '[1]']) {
      const res = await get(`/api/town-layout?slots=4&prev=${encodeURIComponent(prev)}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(bare);
    }
  });
});
