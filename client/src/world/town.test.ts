import { describe, it, expect } from 'vitest';
import { HQ_NODE, roadGraph } from './commuters';
import { placeFactories } from './layout';
import { shortestPath } from './trips';
import { ROAD_WIDTH } from './roads';
import {
  distanceToFootprint,
  distanceToSegment,
  footprintsOverlap,
  planTown,
  townRadius,
  wholeTownRadius,
} from './town';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `owner/repo-${i}`);
const town = (n: number) => planTown(placeFactories(ids(n)));

/** Every street and driveway as a strip: its ends and half its width. */
const strips = (plan: ReturnType<typeof town>) => [
  ...plan.streets.map((s) => ({ a: s.a, b: s.b, half: s.width / 2 })),
  ...plan.driveways.map((d) => ({ a: d.door, b: d.end, half: ROAD_WIDTH / 2 })),
];

describe.each([1, 4, 10])('town with %i factories', (n) => {
  const plan = town(n);

  it('has every factory on the ground, clear of HQ and of every other factory', () => {
    expect(plan.factories).toHaveLength(n);
    for (const [i, a] of plan.factories.entries()) {
      expect(footprintsOverlap(a.footprint, plan.hq)).toBe(false);
      for (const b of plan.factories.slice(i + 1)) {
        expect(footprintsOverlap(a.footprint, b.footprint)).toBe(false);
      }
    }
  });

  it('gives every factory a driveway from its door onto a street', () => {
    for (const f of plan.factories) {
      const drives = plan.driveways.filter((d) => d.building === f.factoryId);
      expect(drives).toHaveLength(1);
      expect(distanceToFootprint(drives[0]!.door, f.footprint)).toBeLessThan(0.01);
      const street = plan.streets.find((x) => x.id === drives[0]!.street)!;
      expect(distanceToSegment(drives[0]!.end, street.a, street.b)).toBeLessThan(0.01);
    }
  });

  it('keeps lamps and trees off roads and buildings', () => {
    for (const prop of [...plan.lamps, ...plan.trees]) {
      for (const road of plan.roads) {
        expect(distanceToSegment(prop, road.from, road.to)).toBeGreaterThan(ROAD_WIDTH / 2);
      }
      for (const s of strips(plan)) expect(distanceToSegment(prop, s.a, s.b)).toBeGreaterThan(s.half);
      expect(distanceToFootprint(prop, plan.hq)).toBeGreaterThanOrEqual(1);
      for (const f of plan.factories) expect(distanceToFootprint(prop, f.footprint)).toBeGreaterThanOrEqual(1);
    }
  });

  it('puts the check bays and queue clear of roads, HQ, factories and the airfield', () => {
    const yard = plan.checkYard;
    expect(footprintsOverlap(yard, plan.hq)).toBe(false);
    expect(footprintsOverlap(yard, plan.airfield.warehouse)).toBe(false);
    expect(footprintsOverlap(yard, plan.airfield.strip)).toBe(false);
    for (const f of plan.factories) expect(footprintsOverlap(yard, f.footprint)).toBe(false);
    for (const road of plan.roads) {
      for (let k = 0; k <= 20; k++) {
        const t = k / 20;
        const p = { x: road.from.x + (road.to.x - road.from.x) * t, z: road.from.z + (road.to.z - road.from.z) * t };
        expect(distanceToFootprint(p, yard)).toBeGreaterThan(ROAD_WIDTH / 2);
      }
    }
    for (const s of strips(plan)) {
      for (let k = 0; k <= 20; k++) {
        const t = k / 20;
        const p = { x: s.a.x + (s.b.x - s.a.x) * t, z: s.a.z + (s.b.z - s.a.z) * t };
        expect(distanceToFootprint(p, yard)).toBeGreaterThan(s.half);
      }
    }
    for (const prop of [...plan.lamps, ...plan.trees]) expect(distanceToFootprint(prop, yard)).toBeGreaterThanOrEqual(1);
  });

  it('has no review office any more', () => {
    expect((plan as unknown as Record<string, unknown>).reviewOffice).toBeUndefined();
  });

  it('frames the outlying sites in the whole-town radius, and HQ-only towns by their factories', () => {
    const radius = wholeTownRadius(plan, placeFactories(ids(n)));
    for (const f of [plan.airfield.warehouse, plan.airfield.strip, ...plan.plots.map((p) => p.footprint)]) {
      expect(radius).toBeGreaterThanOrEqual(Math.hypot(f.centre.x, f.centre.z));
    }
    const empty = planTown([]);
    expect(wholeTownRadius(empty, [])).toBeGreaterThanOrEqual(townRadius([]));
  });

  it('keeps every stop reachable from HQ along the roads', () => {
    const graph = roadGraph(plan);
    for (const node of graph.nodes.keys()) expect(shortestPath(graph, HQ_NODE, node), node).not.toBeNull();
    expect(graph.nodes.has('door:b')).toBe(true);
    expect(graph.nodes.has('yard:bays')).toBe(true);
    expect(graph.nodes.has('yard:archive')).toBe(true);
    expect(graph.nodes.has('yard:art-room')).toBe(true);
  });

  it('plants trees', () => {
    expect(plan.trees.length).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    expect(town(n)).toEqual(plan);
  });
});

describe('lamps near road ends', () => {
  it('stand clear of HQ and the factory at every angle, including diagonals where HQ reaches furthest', () => {
    for (let deg = 0; deg < 360; deg += 5) {
      for (let distance = 18; distance <= 48; distance += 1.5) {
        const a = (deg * Math.PI) / 180;
        const plan = planTown([
          { factoryId: 'f', slot: 0, position: { x: Math.cos(a) * distance, y: 0, z: Math.sin(a) * distance } },
        ]);
        for (const lamp of plan.lamps) {
          expect(distanceToFootprint(lamp, plan.hq)).toBeGreaterThanOrEqual(1);
          expect(distanceToFootprint(lamp, plan.factories[0]!.footprint)).toBeGreaterThanOrEqual(1);
          expect(distanceToSegment(lamp, plan.roads[0]!.from, plan.roads[0]!.to)).toBeGreaterThan(ROAD_WIDTH / 2);
        }
      }
    }
    // About 1500 full town plans, each now with gates, the lot and the plots.
  }, 20_000);
});

describe('townRadius', () => {
  it('holds every factory', () => {
    const placements = placeFactories(ids(10));
    const r = townRadius(placements);
    for (const p of placements) expect(Math.hypot(p.position.x, p.position.z)).toBeLessThan(r);
  });
});
