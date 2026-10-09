import { describe, expect, it } from 'vitest';
import { GRID_COLUMNS, assignSlots, placeFactories, slotPosition } from './layout.js';
import {
  PARKING_SPACES,
  PLOT_IDS,
  distanceToFootprint,
  distanceToSegment,
  footprintsOverlap,
  placementsKey,
  planTown,
  type Footprint,
} from './town.js';
import {
  GATE_A_ID,
  GATE_B_ID,
  HQ_ID,
  MAX_PREVIOUS_SLOTS,
  PARKING_ID,
  buildTownLayout,
  parsePreviousSlots,
  townReachability,
  parseWorkerSlotId,
  workerSlotIds,
  type TownBuilding,
  type TownLayout,
} from './town-layout.js';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `f-${i + 1}`);
const GREYBOX_IDS = ['owner/active-repo', 'owner/quiet-repo', 'owner/closed-repo', 'owner/needs-you-repo'];

const footprint = (b: TownBuilding): Footprint => ({
  centre: b.position,
  halfWidth: b.size.width / 2,
  halfDepth: b.size.depth / 2,
  yaw: b.yaw,
});

/** Eight lines on slots 0-7, so Lines 1-8 stand at the plan's centres. */
const EIGHT = ids(8);
const EIGHT_SLOTS = new Map(EIGHT.map((id, i) => [id, i]));

/** The centres of the plan in docs/visual/town-v2-plan.svg, in world units. */
const TABLE_CENTRES: Record<string, [number, number]> = {
  'f-1': [-38.1, -52.5],
  'f-2': [-14.7, -52.5],
  'f-3': [18.9, -52.5],
  'f-4': [42.3, -52.5],
  'f-5': [-38.1, -7.5],
  'f-6': [-14.7, -7.5],
  'f-7': [18.9, -7.5],
  'f-8': [42.3, -7.5],
  hq: [-75.9, 41.4],
  parking: [-26.4, 41.1],
  'art-room': [-75, -57],
  archive: [-75, -42],
  'qa-lab': [-75, -14.7],
  'recycling-yard': [-75, 6.3],
  'auditors-office': [18.9, 36.9],
  'performance-review-office': [42.3, 36.9],
  warehouse: [78.9, -52.5],
  apron: [70.2, -14.1],
  airstrip: [85.5, 10],
};

/** The fewest crossings on a shortest route over the road graph (by hops), or null if unreachable. */
function crossingsOnRoute(layout: TownLayout, from: string, to: string): number | null {
  const previous = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift()!;
    if (at === to) break;
    for (const r of layout.roads) {
      const next = r.from === at ? r.to : r.to === at ? r.from : null;
      if (next !== null && !previous.has(next)) {
        previous.set(next, at);
        queue.push(next);
      }
    }
  }
  if (!previous.has(to)) return null;
  let count = 0;
  for (let n: string | null = to; n !== null; n = previous.get(n) ?? null) if (n.startsWith('cross:')) count++;
  return count;
}

describe('buildTownLayout', () => {
  it('gives the same layout for the same ids, in any order', () => {
    const layout = buildTownLayout(ids(6));
    expect(buildTownLayout(ids(6))).toEqual(layout);
    expect(buildTownLayout([...ids(6)].reverse())).toEqual(layout);
  });

  it('puts every building at its centre from the plan, within 0.1', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    for (const [id, [x, z]] of Object.entries(TABLE_CENTRES)) {
      const b = layout.buildings.find((q) => q.id === id);
      expect(b, id).toBeDefined();
      expect(Math.abs(b!.position.x - x), `${id} x`).toBeLessThan(0.1);
      expect(Math.abs(b!.position.z - z), `${id} z`).toBeLessThan(0.1);
    }
  });

  it('gives every building one driveway, and HQ only the HQ road onto the south street', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    const driven = layout.buildings.filter((b) => b.type !== 'gate');
    for (const b of driven) {
      expect(layout.driveways.filter((d) => d.building === b.id), `${b.id} driveways`).toHaveLength(1);
    }
    const hqRoads = layout.roads.filter((r) => r.from === HQ_ID || r.to === HQ_ID);
    expect(hqRoads).toHaveLength(1);
    const hqDriveway = layout.driveways.find((d) => d.building === HQ_ID)!;
    expect(hqDriveway.street).toBe('h2');
    const h2 = layout.streets.find((s) => s.id === 'h2')!;
    expect(distanceToSegment(hqDriveway.end, h2.a, h2.b)).toBeLessThan(0.01);
    expect(hqDriveway.door.x).toBeCloseTo(-71, 0);
    expect(hqDriveway.door.z).toBeCloseTo(41.4 - 6, 5);
  });

  it('joins no building to HQ by an edge', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    const buildingIds = new Set(layout.buildings.map((b) => b.id));
    for (const r of layout.roads) {
      if (r.from !== HQ_ID && r.to !== HQ_ID) continue;
      const other = r.from === HQ_ID ? r.to : r.from;
      expect(buildingIds.has(other), `edge ${r.from} - ${r.to}`).toBe(false);
    }
  });

  it('has the six crossings and the cargo crossing, with a stop sign on every approach', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    const names = layout.crossings.map((c) => c.id).sort();
    expect(names).toEqual(
      ['h1', 'h2'].flatMap((h) => ['v1', 'v2', 'v3'].map((v) => `cross:${h}-${v}`)).concat('cross:h1-cargo').sort(),
    );
    for (const c of layout.crossings) {
      expect(c.stops.map((s) => s.approach).sort(), c.id).toEqual(['east', 'north', 'south', 'west']);
    }
  });

  it('stops the south street at the east street, short of the runway', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    const h2 = layout.streets.find((s) => s.id === 'h2')!;
    const v3 = layout.streets.find((s) => s.id === 'v3')!;
    const runway = footprint(layout.buildings.find((b) => b.id === 'airstrip')!);
    expect(Math.max(h2.a.x, h2.b.x)).toBeLessThanOrEqual(61.2 + 1e-9);
    expect(Math.max(h2.a.x, h2.b.x)).toBeGreaterThanOrEqual(v3.a.x);
    expect(distanceToSegment(runway.centre, h2.a, h2.b)).toBeGreaterThan(runway.halfWidth + 5);
    for (const s of layout.streets) expect(s.width).toBe(5);
  });

  it('reaches every building through streets, with at least two crossings from HQ to Line 3', () => {
    const layout = buildTownLayout(EIGHT, EIGHT_SLOTS);
    expect([...townReachability(layout)].sort()).toEqual(layout.buildings.map((b) => b.id).sort());
    expect(crossingsOnRoute(layout, HQ_ID, 'f-3')).toBeGreaterThanOrEqual(2);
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
    expect(distanceToFootprint(byId.get(GATE_B_ID)!.position, lot)).toBeLessThan(35);
    const { spaces } = planTown(placeFactories(GREYBOX_IDS)).lot;
    expect(spaces).toHaveLength(20);
    expect(PARKING_SPACES).toBe(20);
    for (const space of spaces) expect(distanceToFootprint(space, lot)).toBe(0);
  });

  it('has the seven plots, each with a driveway, and keeps the review office in the plan', () => {
    const layout = buildTownLayout(GREYBOX_IDS);
    expect(PLOT_IDS).toHaveLength(7);
    expect(PLOT_IDS).toContain('canteen');
    for (const id of PLOT_IDS) {
      expect(layout.buildings.find((b) => b.id === id)?.type, id).toBe('plot');
      expect(layout.roads.some((r) => r.from === id), id + ' has a road').toBe(true);
    }
    expect(layout.buildings.some((b) => b.id === 'review-office')).toBe(false);
  });

  it('draws Lines 7 and 8 as spare plots until a line takes their slot', () => {
    const six = buildTownLayout(ids(6), new Map(ids(6).map((id, i) => [id, i])));
    expect(six.buildings.filter((b) => b.id.endsWith('-spare')).map((b) => b.id).sort()).toEqual([
      'line-7-spare',
      'line-8-spare',
    ]);
    expect(buildTownLayout(EIGHT, EIGHT_SLOTS).buildings.some((b) => b.id.endsWith('-spare'))).toBe(false);
  });

  it('lays factories on a fixed-width grid that does not depend on the line count', () => {
    const row = Array.from({ length: GRID_COLUMNS }, (_, i) => slotPosition(i));
    expect(new Set(row.map((p) => p.z)).size).toBe(1);
    expect(new Set(row.map((p) => p.x)).size).toBe(GRID_COLUMNS);
    expect(slotPosition(GRID_COLUMNS).x).toBe(slotPosition(0).x);
    // Lines 5-8 stand south of Lines 1-4, and further rows go north of them.
    expect(slotPosition(GRID_COLUMNS).z).toBeGreaterThan(slotPosition(0).z);
    expect(slotPosition(2 * GRID_COLUMNS).z).toBeLessThan(slotPosition(0).z);
    for (const n of [1, 4, 12]) {
      for (const p of placeFactories(ids(n))) expect(p.position).toEqual(slotPosition(p.slot));
    }
  });

  it('keeps every existing building in place going from 6 to 9 lines, adding a row north', () => {
    const before = placeFactories(ids(6));
    const previous = new Map(before.map((p) => [p.factoryId, p.slot]));
    const after = placeFactories(ids(9), previous);
    for (const p of before) expect(after.find((q) => q.factoryId === p.factoryId)).toEqual(p);
    const layoutBefore = buildTownLayout(ids(6), previous);
    const layoutAfter = buildTownLayout(ids(9), previous);
    for (const b of layoutBefore.buildings.filter((x) => x.type === 'factory')) {
      expect(layoutAfter.buildings.find((x) => x.id === b.id)).toEqual(b);
    }
    expect(layoutBefore.buildings.filter((x) => x.type === 'factory')).toHaveLength(6);
    const slots = assignSlots(ids(9), previous);
    const fresh = ids(9)
      .filter((id) => !previous.has(id))
      .map((id) => slots.get(id)!);
    expect(fresh).toHaveLength(3);
    // The new lines take the spare slots of the south row first, then the first row north.
    expect(fresh.filter((n) => n >= 2 * GRID_COLUMNS).length).toBeGreaterThanOrEqual(1);
    const north = layoutAfter.buildings.find((b) => b.id === ids(9).find((id) => slots.get(id)! >= 2 * GRID_COLUMNS))!;
    expect(north.position.z).toBeLessThan(-52.5);
    expect(layoutAfter.streets.length).toBeGreaterThan(layoutBefore.streets.length);
  });

  it('describes every building with an id, a type, a position and a size', () => {
    for (const b of buildTownLayout(ids(4)).buildings) {
      expect(typeof b.id).toBe('string');
      expect(['hq', 'factory', 'warehouse', 'apron', 'airstrip', 'gate', 'parking', 'plot']).toContain(b.type);
      expect(Number.isFinite(b.position.x) && Number.isFinite(b.position.z)).toBe(true);
      expect(b.size.width).toBeGreaterThan(0);
      expect(b.size.depth).toBeGreaterThan(0);
    }
  });

  for (let n = 1; n <= 12; n++) {
    it(`with ${n} slot(s): no footprints overlap, no street runs through a building, every building reaches HQ`, () => {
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
      const yard = planTown(placeFactories(ids(n))).checkYard;
      // The cargo road, airport road and taxiway end at the walls of their own buildings.
      for (const s of layout.streets.filter((x) => !['cargo', 'airport', 'taxiway'].includes(x.id))) {
        for (const b of buildings) {
          expect(
            distanceToSegment(b.position, s.a, s.b),
            `street ${s.id} runs through ${b.id}`,
          ).toBeGreaterThan(0);
        }
        for (let k = 0; k <= 40; k++) {
          const p = { x: s.a.x + ((s.b.x - s.a.x) * k) / 40, z: s.a.z + ((s.b.z - s.a.z) * k) / 40 };
          for (const b of buildings) {
            expect(distanceToFootprint(p, footprint(b)), `street ${s.id} crosses ${b.id}`).toBeGreaterThan(0);
          }
          expect(distanceToFootprint(p, yard), `street ${s.id} crosses the check yard`).toBeGreaterThan(0);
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
