import { describe, it, expect } from 'vitest';
import { roadLength, roadStartZ, visitPoints } from './roads';
import { makeRoute, pointAt } from './visits';

describe('visit route', () => {
  it('starts at the road end, goes round the building and ends on the pad', () => {
    const points = visitPoints(40, 3, { x: 1, z: 1 });
    expect(points[0]).toEqual({ x: 0, z: roadStartZ(40) });
    expect(points.length).toBeGreaterThan(3);
    const route = makeRoute(points);
    const last = points[points.length - 1]!;
    const straight = Math.hypot(points[0]!.x - last.x, points[0]!.z - last.z);
    expect(route.length).toBeGreaterThan(straight);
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

  it('lengthens the road with the distance to HQ, never below zero', () => {
    expect(roadLength(50)).toBeGreaterThan(roadLength(30));
    expect(roadLength(0)).toBe(0);
  });
});
