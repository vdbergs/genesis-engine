import { describe, it, expect } from 'vitest';
import { visitPoints } from './roads';
import { makeRoute, pointAt } from './visits';

describe('visit route', () => {
  it('starts at the street approach, goes round the building and ends on the pad', () => {
    const approach = [
      { x: -20, z: 30 },
      { x: 0, z: 30 },
      { x: 0, z: 8 },
    ];
    const points = visitPoints(approach, 3, { x: 1, z: 1 });
    expect(points.slice(0, 3)).toEqual(approach);
    expect(points.length).toBeGreaterThan(5);
    const route = makeRoute(points);
    const last = points[points.length - 1]!;
    expect(pointAt(route, route.length)).toMatchObject(last);
    // Every position along it lies on one of the legs between the points.
    for (let s = 0; s <= route.length; s += 0.25) {
      const p = pointAt(route, s);
      const onLeg = points.slice(1).some((b, i) => {
        const a = points[i]!;
        return (
          Math.abs(p.x - a.x) + Math.abs(p.x - b.x) <= Math.abs(a.x - b.x) + 1e-6 &&
          Math.abs(p.z - a.z) + Math.abs(p.z - b.z) <= Math.abs(a.z - b.z) + 1e-6
        );
      });
      expect(onLeg).toBe(true);
    }
  });
});
