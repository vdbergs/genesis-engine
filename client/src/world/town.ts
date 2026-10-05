/**
 * Town plan: where HQ, factories, roads, lamps and trees stand. Pure maths on top of
 * the slot layout, so tests can check it without a scene. HQ is at the origin; every
 * factory faces HQ (its local +z points at it, as `lookAt(0, 0, 0)` leaves it).
 */
import type { FactoryPlacement } from './layout';
import { ROAD_END_Z, ROAD_HQ_GAP, ROAD_WIDTH } from './roads';

export interface Vec2 {
  x: number;
  z: number;
}

/** An oriented rectangle on the ground: centre, half sizes and the angle of its local +z from world +z. */
export interface Footprint {
  centre: Vec2;
  halfWidth: number;
  halfDepth: number;
  yaw: number;
}

/** HQ's block: 14 by 10 m, axis aligned, plus a margin for its plinth. */
export const HQ_FOOTPRINT: Footprint = { centre: { x: 0, z: 0 }, halfWidth: 8, halfDepth: 6, yaw: 0 };
/** A factory: 16 m wide, 8 m deep across its door, plus the yard behind the building. */
const FACTORY_HALF_WIDTH = 8;
const FACTORY_HALF_DEPTH = 4.5;

export interface TownRoad {
  factoryId: string;
  from: Vec2;
  to: Vec2;
}

export interface TownProp {
  name: string;
  x: number;
  z: number;
}

export interface TownPlan {
  hq: Footprint;
  factories: { factoryId: string; footprint: Footprint }[];
  roads: TownRoad[];
  lamps: TownProp[];
  trees: TownProp[];
}

/** Lamps stand this far beside a road's centre line and this far apart. */
const LAMP_OFFSET = ROAD_WIDTH / 2 + 1;
const LAMP_PITCH = 12;
/** Clear space around a prop and the thing it must avoid. */
const PROP_CLEARANCE = 2.5;
/** A lamp keeps at least this much space from a building's walls. */
const LAMP_CLEARANCE = 1;
const TREE_RADIUS = 1.2;
const TREE_CLEARANCE = 2;
/** Trees grow on a grid this coarse, a deterministic scatter. */
const TREE_GRID = 14;
const TREE_JITTER = 4;

function factoryFootprint(placement: FactoryPlacement): Footprint {
  const { x, z } = placement.position;
  return {
    centre: { x, z },
    halfWidth: FACTORY_HALF_WIDTH,
    halfDepth: FACTORY_HALF_DEPTH,
    // `lookAt` turns local +z towards the origin.
    yaw: Math.atan2(-x, -z),
  };
}

/** Local axes of a footprint in world space: [right, forward]. */
function axes(f: Footprint): [Vec2, Vec2] {
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  return [
    { x: c, z: -s },
    { x: s, z: c },
  ];
}

/** The four corners of a footprint, grown by `margin`. */
export function corners(f: Footprint, margin = 0): Vec2[] {
  const [r, fw] = axes(f);
  const w = f.halfWidth + margin;
  const d = f.halfDepth + margin;
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a, b]) => ({
    x: f.centre.x + r.x * w * a! + fw.x * d * b!,
    z: f.centre.z + r.z * w * a! + fw.z * d * b!,
  }));
}

/** Axis-aligned bounding box of a footprint, grown by `margin`. */
export function bounds(f: Footprint, margin = 0): { x0: number; x1: number; z0: number; z1: number } {
  const cs = corners(f, margin);
  return {
    x0: Math.min(...cs.map((c) => c.x)),
    x1: Math.max(...cs.map((c) => c.x)),
    z0: Math.min(...cs.map((c) => c.z)),
    z1: Math.max(...cs.map((c) => c.z)),
  };
}

/** True if two oriented rectangles overlap (separating axis test). */
export function footprintsOverlap(a: Footprint, b: Footprint, margin = 0): boolean {
  const ca = corners(a, margin / 2);
  const cb = corners(b, margin / 2);
  for (const f of [a, b]) {
    for (const axis of axes(f)) {
      const pa = ca.map((c) => c.x * axis.x + c.z * axis.z);
      const pb = cb.map((c) => c.x * axis.x + c.z * axis.z);
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}

/** Distance from point `p` to the segment `a`-`b`. */
export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

/** Distance from `p` to the nearest point of a footprint (0 inside it). */
export function distanceToFootprint(p: Vec2, f: Footprint): number {
  const [r, fw] = axes(f);
  const dx = p.x - f.centre.x;
  const dz = p.z - f.centre.z;
  const local = { x: dx * r.x + dz * r.z, z: dx * fw.x + dz * fw.z };
  return Math.hypot(
    Math.max(Math.abs(local.x) - f.halfWidth, 0),
    Math.max(Math.abs(local.z) - f.halfDepth, 0),
  );
}

/** The road from a factory's front yard to HQ's edge, in world coordinates (as `RoadMesh` lays it). */
function roadFor(placement: FactoryPlacement): TownRoad {
  const { x, z } = placement.position;
  const distance = Math.hypot(x, z);
  const ux = x / distance;
  const uz = z / distance;
  return {
    factoryId: placement.factoryId,
    from: { x: x - ux * ROAD_END_Z, z: z - uz * ROAD_END_Z },
    to: { x: ux * ROAD_HQ_GAP, z: uz * ROAD_HQ_GAP },
  };
}

/** Deterministic pseudo-random number in [0, 1) from two integers. */
function noise(i: number, j: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function planTown(placements: readonly FactoryPlacement[]): TownPlan {
  const hq = HQ_FOOTPRINT;
  const factories = placements.map((p) => ({ factoryId: p.factoryId, footprint: factoryFootprint(p) }));
  const roads = placements.map(roadFor);

  const blocked = (p: Vec2, clearance: number): boolean =>
    roads.some((r) => distanceToSegment(p, r.from, r.to) < ROAD_WIDTH / 2 + clearance) ||
    distanceToFootprint(p, hq) < clearance ||
    factories.some((f) => distanceToFootprint(p, f.footprint) < clearance);

  const lamps: TownProp[] = [];
  for (const road of roads) {
    const dx = road.to.x - road.from.x;
    const dz = road.to.z - road.from.z;
    const length = Math.hypot(dx, dz);
    if (length < LAMP_PITCH / 2) continue;
    const ux = dx / length;
    const uz = dz / length;
    const count = Math.max(1, Math.floor(length / LAMP_PITCH));
    for (let k = 0; k < count; k++) {
      const along = ((k + 0.5) / count) * length;
      const p = {
        x: road.from.x + ux * along - uz * LAMP_OFFSET,
        z: road.from.z + uz * along + ux * LAMP_OFFSET,
      };
      // Lamps stand on one side of the road; a neighbouring road may need the spot.
      if (blocked(p, LAMP_CLEARANCE) || roads.some((r) => r !== road && distanceToSegment(p, r.from, r.to) < ROAD_WIDTH / 2 + PROP_CLEARANCE)) continue;
      lamps.push({ name: `lamp-${road.factoryId}-${k}`, ...p });
    }
  }

  // Trees: a jittered grid across the town, out of the way of roads, buildings and lamps.
  const extent = Math.max(
    60,
    ...placements.map((p) => Math.hypot(p.position.x, p.position.z) + 22),
  );
  const cells = Math.ceil(extent / TREE_GRID);
  const trees: TownProp[] = [];
  for (let i = -cells; i <= cells; i++) {
    for (let j = -cells; j <= cells; j++) {
      const p = {
        x: i * TREE_GRID + (noise(i, j) - 0.5) * 2 * TREE_JITTER,
        z: j * TREE_GRID + (noise(j + 91, i - 17) - 0.5) * 2 * TREE_JITTER,
      };
      if (Math.hypot(p.x, p.z) > extent) continue;
      if (noise(i + 7, j + 3) < 0.4) continue;
      if (blocked(p, TREE_RADIUS + TREE_CLEARANCE)) continue;
      if (lamps.some((l) => Math.hypot(l.x - p.x, l.z - p.z) < TREE_RADIUS + PROP_CLEARANCE)) continue;
      trees.push({ name: `tree-${i}-${j}`, ...p });
    }
  }

  return { hq, factories, roads, lamps, trees };
}

/** Radius of the circle round HQ that holds every factory, for camera framing. */
export function townRadius(placements: readonly FactoryPlacement[]): number {
  return Math.max(
    HQ_FOOTPRINT.halfWidth,
    ...placements.map((p) => Math.hypot(p.position.x, p.position.z) + FACTORY_HALF_WIDTH),
  );
}
