import { describe, expect, it } from 'vitest';
import { GRID_COLUMNS, assignSlots, placeFactories, slotPosition } from './layout.js';
import {
  OUTLYING_RADIUS,
  PARKING_SPACES,
  PLOT_IDS,
  distanceToFootprint,
  footprintsOverlap,
  placementsKey,
  planTown,
  type Footprint,
} from './town.js';
import {
  GATE_A_ID,
  GATE_B_ID,
  MAX_PREVIOUS_SLOTS,
  PARKING_ID,
  buildTownLayout,
  parsePreviousSlots,
  townReachability,
  parseWorkerSlotId,
  workerSlotIds,
  type TownBuilding,
} from './town-layout.js';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `f-${i + 1}`);
const GREYBOX_IDS = ['owner/active-repo', 'owner/quiet-repo', 'owner/closed-repo', 'owner/needs-you-repo'];

const footprint = (b: TownBuilding): Footprint => ({
  centre: b.position,
  halfWidth: b.size.width / 2,
  halfDepth: b.size.depth / 2,
  yaw: b.yaw,
});

describe('buildTownLayout', () => {
  it('gives the same layout for the same ids, in any order', () => {
    const layout = buildTownLayout(ids(6));
    expect(buildTownLayout(ids(6))).toEqual(layout);
    expect(buildTownLayout([...ids(6)].reverse())).toEqual(layout);
  });

  it('puts the warehouse and airstrip far out, each with its own road', () => {
    const layout = buildTownLayout(GREYBOX_IDS);
    for (const id of ['warehouse', 'airstrip']) {
      const b = layout.buildings.find((x) => x.id === id)!;
      expect(Math.hypot(b.position.x, b.position.z), id).toBeGreaterThanOrEqual(OUTLYING_RADIUS);
      expect(layout.roads.some((r) => r.from === id), id + ' has a road').toBe(true);
    }
  });

  it('gives HQ Gate A and Gate B on its edge, and a 20-space lot beside Gate B', () => {
    const layout = buildTownLayout(GREYBOX_IDS);
    const byId = new Map(layout.buildings.map((b) => [b.id, b]));
    const hq = footprint(byId.get('hq')!);
    for (const id of [GATE_A_ID, GATE_B_ID]) {
      expect(byId.get(id)?.type).toBe('gate');
      expect(distanceToFootprint(byId.get(id)!.position, hq)).toBeLessThan(2);
    }
    expect(byId.get(PARKING_ID)?.type).toBe('parking');
    const lot = footprint(byId.get(PARKING_ID)!);
    expect(distanceToFootprint(byId.get(GATE_B_ID)!.position, lot)).toBeLessThan(5);
    const { spaces } = planTown(placeFactories(GREYBOX_IDS)).lot;
    expect(spaces).toHaveLength(20);
    expect(PARKING_SPACES).toBe(20);
    for (const space of spaces) expect(distanceToFootprint(space, lot)).toBe(0);
  });

  it('has the seven plots, each with a road, and keeps the review office in the plan', () => {
    const layout = buildTownLayout(GREYBOX_IDS);
    expect(PLOT_IDS).toHaveLength(7);
    expect(PLOT_IDS).toContain('canteen');
    for (const id of PLOT_IDS) {
      expect(layout.buildings.find((b) => b.id === id)?.type, id).toBe('plot');
      expect(layout.roads.some((r) => r.from === id), id + ' has a road').toBe(true);
    }
    expect(layout.buildings.some((b) => b.id === 'review-office')).toBe(false);
  });

  it('lays factories on a fixed-width grid that does not depend on the line count', () => {
    const row = Array.from({ length: GRID_COLUMNS }, (_, i) => slotPosition(i));
    expect(new Set(row.map((p) => p.z)).size).toBe(1);
    expect(new Set(row.map((p) => p.x)).size).toBe(GRID_COLUMNS);
    expect(slotPosition(GRID_COLUMNS).x).toBe(slotPosition(0).x);
    // The next row stands further out from HQ.
    expect(Math.abs(slotPosition(GRID_COLUMNS).z)).toBeGreaterThan(Math.abs(slotPosition(0).z));
    for (const n of [1, 4, 12]) {
      for (const p of placeFactories(ids(n))) expect(p.position).toEqual(slotPosition(p.slot));
    }
  });

  it('keeps existing buildings in place when sticky slots grow from 4 to 9 lines, adding rows', () => {
    const before = placeFactories(ids(4));
    const previous = new Map(before.map((p) => [p.factoryId, p.slot]));
    const after = placeFactories(ids(9), previous);
    for (const p of before) expect(after.find((q) => q.factoryId === p.factoryId)).toEqual(p);
    const layoutBefore = buildTownLayout(ids(4));
    const layoutAfter = buildTownLayout(ids(9), previous);
    for (const b of buildTownLayout(ids(4), previous).buildings.filter((x) => x.type === 'factory')) {
      expect(layoutAfter.buildings.find((x) => x.id === b.id)).toEqual(b);
    }
    expect(layoutBefore.buildings.filter((x) => x.type === 'factory')).toHaveLength(4);
    const slots = assignSlots(ids(9), previous);
    const fresh = ids(9)
      .filter((id) => !previous.has(id))
      .map((id) => slots.get(id)!);
    const row0Free = GRID_COLUMNS - 4;
    expect(fresh.filter((n) => n < GRID_COLUMNS)).toHaveLength(row0Free);
    expect(fresh.filter((n) => n >= GRID_COLUMNS && n < 2 * GRID_COLUMNS)).toHaveLength(5 - row0Free);
  });

  it('describes every building with an id, a type, a position and a size', () => {
    for (const b of buildTownLayout(ids(4)).buildings) {
      expect(typeof b.id).toBe('string');
      expect(['hq', 'factory', 'warehouse', 'airstrip', 'gate', 'parking', 'plot']).toContain(b.type);
      expect(Number.isFinite(b.position.x) && Number.isFinite(b.position.z)).toBe(true);
      expect(b.size.width).toBeGreaterThan(0);
      expect(b.size.depth).toBeGreaterThan(0);
    }
  });

  for (let n = 1; n <= 12; n++) {
    it(`with ${n} slot(s): no footprints overlap and every building reaches HQ`, () => {
      const layout = buildTownLayout(ids(n));
      expect(layout.buildings.filter((b) => b.type === 'factory')).toHaveLength(n);
      const { buildings } = layout;
      for (let i = 0; i < buildings.length; i++) {
        for (let j = i + 1; j < buildings.length; j++) {
          expect(
            footprintsOverlap(footprint(buildings[i]!), footprint(buildings[j]!)),
            `${buildings[i]!.id} overlaps ${buildings[j]!.id}`,
          ).toBe(false);
        }
      }
      // Each road must run from its own building to HQ without crossing any other building.
      const byId = new Map(buildings.map((b) => [b.id, b]));
      for (const r of layout.roads) {
        const own = footprint(byId.get(r.from)!);
        const hq = footprint(byId.get(r.to)!);
        expect(distanceToFootprint(r.a, own), `${r.from} road starts at its building`).toBeLessThan(1);
        expect(distanceToFootprint(r.b, hq), `${r.from} road ends at its target`).toBeLessThan(3);
        const others = buildings
          .filter((b) => b.id !== r.from && b.id !== r.to && b.type !== 'gate')
          .map(footprint);
        for (let k = 0; k <= 40; k++) {
          const p = { x: r.a.x + ((r.b.x - r.a.x) * k) / 40, z: r.a.z + ((r.b.z - r.a.z) * k) / 40 };
          for (const o of others) {
            expect(distanceToFootprint(p, o), `${r.from} road crosses a building`).toBeGreaterThan(0);
          }
        }
      }
      // The check yard is no building, but no road may run through it.
      const yard = planTown(placeFactories(ids(n))).checkYard;
      for (const r of layout.roads) {
        for (let k = 0; k <= 40; k++) {
          const p = { x: r.a.x + ((r.b.x - r.a.x) * k) / 40, z: r.a.z + ((r.b.z - r.a.z) * k) / 40 };
          expect(distanceToFootprint(p, yard), `${r.from} road crosses the check yard`).toBeGreaterThan(0);
        }
      }
      expect([...townReachability(layout)].sort()).toEqual(buildings.map((b) => b.id).sort());
    });
  }
});

describe('placementsKey', () => {
  it('changes when the factory count changes', () => {
    expect(placementsKey(placeFactories(ids(3)))).not.toBe(placementsKey(placeFactories(ids(4))));
  });
});

describe('workerSlotIds', () => {
  const factory = (id: string, workers: number) => ({
    id,
    zones: [
      {
        agents: [
          ...Array.from({ length: workers }, (_, i) => ({ id: `worker-${i + 1}`, role: 'worker' })),
          { id: 'reviewer-1', role: 'reviewer' },
        ],
      },
    ],
  });

  it('gives one block per worker slot, the first one keyed by its factory', () => {
    expect(workerSlotIds([factory('a', 1), factory('b', 3), factory('c', 0)])).toEqual([
      'a',
      'b',
      'b#worker-2',
      'b#worker-3',
      'c',
    ]);
  });

  it('keeps a factory with no worker in on the map as its own block', () => {
    expect(workerSlotIds([factory('c', 0)])).toEqual(['c']);
  });

  it('grows and shrinks the town with the slot count', () => {
    const blocks = (workers: number) =>
      buildTownLayout(workerSlotIds([factory('a', workers)])).buildings.filter((b) => b.type === 'factory');
    expect(blocks(3)).toHaveLength(3);
    expect(blocks(5)).toHaveLength(5);
    expect(blocks(1)).toHaveLength(1);
  });

  it('reads a worker slot id back to its factory and agent', () => {
    expect(parseWorkerSlotId('owner/b#worker-2')).toEqual({ factoryId: 'owner/b', agentId: 'worker-2' });
    expect(parseWorkerSlotId('owner/b')).toEqual({ factoryId: 'owner/b', agentId: null });
  });
});

describe('parsePreviousSlots', () => {
  it('keeps whole, in-range slots for known ids', () => {
    expect(parsePreviousSlots('{"f-1":5,"f-2":0}', ids(2))).toEqual(
      new Map([
        ['f-1', 5],
        ['f-2', 0],
      ]),
    );
  });

  it('drops unknown ids and bad slots, and ignores anything that is not an object', () => {
    const raw = JSON.stringify({ 'f-1': -1, 'f-2': 1.5, 'f-3': MAX_PREVIOUS_SLOTS, 'f-4': '2', other: 3, 'f-5': 7 });
    expect(parsePreviousSlots(raw, ids(5))).toEqual(new Map([['f-5', 7]]));
    expect(parsePreviousSlots('[1,2]', ids(2))).toBeUndefined();
    expect(parsePreviousSlots('not json', ids(2))).toBeUndefined();
    expect(parsePreviousSlots('{"f-1":1e9}', ids(2))).toBeUndefined();
    expect(parsePreviousSlots(null, ids(2))).toBeUndefined();
  });

  it('lets a grown town keep its sticky slots', () => {
    const before = placeFactories(ids(3));
    const raw = JSON.stringify(Object.fromEntries(before.map((p) => [p.factoryId, p.slot])));
    const after = placeFactories(ids(5), parsePreviousSlots(raw, ids(5)));
    for (const p of before) expect(after.find((q) => q.factoryId === p.factoryId)!.slot).toBe(p.slot);
  });
});
