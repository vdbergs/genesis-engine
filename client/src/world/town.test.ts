import { describe, it, expect } from 'vitest';
import { placeFactories } from './layout';
import { ROAD_WIDTH } from './roads';
import {
  distanceToFootprint,
  distanceToSegment,
  footprintsOverlap,
  planTown,
  townRadius,
} from './town';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `owner/repo-${i}`);
const town = (n: number) => planTown(placeFactories(ids(n)));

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

  it('gives every factory a road that reaches from its yard to HQ', () => {
    expect(plan.roads.map((r) => r.factoryId).sort()).toEqual(ids(n).sort());
    for (const road of plan.roads) {
      const factory = plan.factories.find((f) => f.factoryId === road.factoryId)!;
      expect(distanceToFootprint(road.from, factory.footprint)).toBeLessThan(ROAD_WIDTH * 2);
      expect(distanceToFootprint(road.to, plan.hq)).toBeLessThan(ROAD_WIDTH * 2);
    }
  });

  it('keeps lamps and trees off roads and buildings', () => {
    for (const prop of [...plan.lamps, ...plan.trees]) {
      for (const road of plan.roads) {
        expect(distanceToSegment(prop, road.from, road.to)).toBeGreaterThan(ROAD_WIDTH / 2);
      }
      expect(distanceToFootprint(prop, plan.hq)).toBeGreaterThanOrEqual(1);
      for (const f of plan.factories) expect(distanceToFootprint(prop, f.footprint)).toBeGreaterThanOrEqual(1);
    }
  });

  it('plants trees and lamps', () => {
    expect(plan.trees.length).toBeGreaterThan(0);
    expect(plan.lamps.length).toBeGreaterThan(0);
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
  });
});

describe('townRadius', () => {
  it('holds every factory', () => {
    const placements = placeFactories(ids(10));
    const r = townRadius(placements);
    for (const p of placements) expect(Math.hypot(p.position.x, p.position.z)).toBeLessThan(r);
  });
});
