/**
 * The default camera: where to stand so the whole town is in view. The town is a block of
 * streets and buildings, so it is fitted by its bounds, not by a circle round HQ.
 */
import type { TownLayout } from '@world/town-layout';

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** The ground rectangle that holds every building and street of the layout. */
export function townBounds(layout: Pick<TownLayout, 'buildings' | 'streets'>): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const add = (x: number, z: number, halfX: number, halfZ: number): void => {
    bounds.minX = Math.min(bounds.minX, x - halfX);
    bounds.maxX = Math.max(bounds.maxX, x + halfX);
    bounds.minZ = Math.min(bounds.minZ, z - halfZ);
    bounds.maxZ = Math.max(bounds.maxZ, z + halfZ);
  };
  for (const b of layout.buildings) {
    // A quarter turn swaps the footprint's sides.
    const swap = Math.abs(Math.sin(b.yaw)) > 0.5;
    add(
      b.position.x,
      b.position.z,
      (swap ? b.size.depth : b.size.width) / 2,
      (swap ? b.size.width : b.size.depth) / 2,
    );
  }
  for (const s of layout.streets) {
    const half = s.width / 2;
    add(
      (s.a.x + s.b.x) / 2,
      (s.a.z + s.b.z) / 2,
      Math.abs(s.b.x - s.a.x) / 2 + half,
      Math.abs(s.b.z - s.a.z) / 2 + half,
    );
  }
  return bounds;
}

/** The room left round the town's bounds: they are fitted corner by corner, so a little is enough. */
export const BOUNDS_MARGIN = 1.03;

/**
 * The camera position and target that frame `bounds` seen from `direction` (towards the camera),
 * at a vertical field of view of `fovDeg` degrees and the given aspect ratio, with `margin` to spare.
 */
export function fitBounds(
  bounds: Bounds,
  fovDeg: number,
  aspect: number,
  direction: { x: number; y: number; z: number },
  margin: number,
): { target: { x: number; z: number }; distance: number } {
  const target = { x: (bounds.minX + bounds.maxX) / 2, z: (bounds.minZ + bounds.maxZ) / 2 };
  const length = Math.hypot(direction.x, direction.y, direction.z);
  const d = { x: direction.x / length, y: direction.y / length, z: direction.z / length };
  // The screen axes: right is perpendicular to the view direction on the ground; up is perpendicular to both.
  const flat = Math.hypot(d.x, d.z);
  const right = { x: -d.z / flat, y: 0, z: d.x / flat };
  const up = {
    x: d.y * (d.x / flat) * -1,
    y: flat,
    z: d.y * (d.z / flat) * -1,
  };
  const tanY = Math.tan((fovDeg * Math.PI) / 360);
  const tanX = tanY * aspect;
  let distance = 0;
  for (const x of [bounds.minX, bounds.maxX]) {
    for (const z of [bounds.minZ, bounds.maxZ]) {
      const p = { x: x - target.x, y: 0, z: z - target.z };
      const r = Math.abs(p.x * right.x + p.z * right.z);
      const u = Math.abs(p.x * up.x + p.y * up.y + p.z * up.z);
      // How far the point is towards the camera from the target.
      const w = p.x * d.x + p.y * d.y + p.z * d.z;
      distance = Math.max(distance, r / tanX + w, u / tanY + w);
    }
  }
  return { target, distance: distance * margin };
}

/** How far round HQ's centre the phone's first view reaches: HQ, its Gate A queue and its road. */
const HQ_REACH = 14;

/** The phone's first view: HQ and its yard, seen as the default camera sees the town. */
export function fitHq(
  hq: { x: number; z: number },
  fovDeg: number,
  aspect: number,
  direction: { x: number; y: number; z: number },
): { target: { x: number; z: number }; distance: number } {
  const bounds = { minX: hq.x - HQ_REACH, maxX: hq.x + HQ_REACH, minZ: hq.z - HQ_REACH, maxZ: hq.z + HQ_REACH };
  return fitBounds(bounds, fovDeg, aspect, direction, BOUNDS_MARGIN);
}
