import { describe, expect, it } from 'vitest';
import { placeFactories } from './layout.js';
import { distanceToFootprint, footprintsOverlap, placementsKey, planTown, type Footprint } from './town.js';
import {
  MAX_PREVIOUS_SLOTS,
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

  it('keeps the warehouse and airstrip where they stand today', () => {
    const { buildings } = buildTownLayout(GREYBOX_IDS);
    const warehouse = buildings.find((b) => b.id === 'warehouse')!;
    const strip = buildings.find((b) => b.id === 'airstrip')!;
    expect(warehouse.position.x).toBeCloseTo(21.2503681783595, 9);
    expect(warehouse.position.z).toBeCloseTo(5.694018992255456, 9);
    expect(warehouse.yaw).toBeCloseTo(-1.8325957145940461, 9);
    expect(strip.position.x).toBeCloseTo(-33.48346360241507, 9);
    expect(strip.position.z).toBeCloseTo(5.904038040675644, 9);
    expect(strip.yaw).toBeCloseTo(-2.96705972839036, 9);
  });

  it('describes every building with an id, a type, a position and a size', () => {
    for (const b of buildTownLayout(ids(4)).buildings) {
      expect(typeof b.id).toBe('string');
      expect(['hq', 'factory', 'warehouse', 'airstrip']).toContain(b.type);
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
        const others = buildings.filter((b) => b.id !== r.from && b.id !== r.to).map(footprint);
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
