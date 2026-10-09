/**
 * Town plan: where HQ, factories, roads, lamps and trees stand. Pure maths on top of
 * the slot layout, so tests can check it without a scene. HQ is at the origin; every
 * factory faces HQ (its local +z points at it, as `lookAt(0, 0, 0)` leaves it).
 */
import type { FactoryPlacement } from './layout.js';
import { ROAD_END_Z, ROAD_HQ_GAP, ROAD_WIDTH } from './road-consts.js';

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
  airfield: Airfield;
  /** The 3 check bays with the queue of waiting cars in front of them. */
  checkYard: Footprint;
  /** The review office near HQ, where reviewers and critics work. */
  reviewOffice: Footprint;
  /** The Laya decision desk beside HQ. */
  layaDesk: Footprint;
  /** Gate A (the backlog queue) and Gate B (the staff gate), on HQ's edge. */
  gates: { a: Footprint; b: Footprint };
  /** The staff parking lot beside Gate B. */
  lot: ParkingLot;
  /** The six plots south of HQ: art room, archive, recycling yard, auditor's office, performance review office, QA lab. */
  plots: { id: string; footprint: Footprint }[];
}

/** The parking lot: its block and the centre of each of its spaces. */
export interface ParkingLot {
  footprint: Footprint;
  spaces: Vec2[];
}

/** The warehouse beside HQ and the airstrip with the plane parked at its near end. */
export interface Airfield {
  warehouse: Footprint;
  strip: Footprint;
  /** Where the plane parks, and the unit direction it taxis and takes off along. */
  park: Vec2;
  heading: Vec2;
}

/** A gate: 4 m wide, 2 m deep, a hair outside HQ's edge. */
export const GATE_HALF = { width: 2, depth: 1 };
const GATE_GAP = 0.2;
/** Gate A stands in HQ's north wall, facing the factory grid, at this x; Gate B faces east from its east wall. */
const GATE_A_X = -4;
/**
 * The lot: 20 spaces in 2 rows of 10, beside Gate B and just south of its road, in the wedge
 * between the factory roads from the north, the plot roads from the south and the warehouse road.
 */
export const PARKING_SPACES = 20;
const LOT_HALF = { width: 12, depth: 4 };
/** How far south of Gate B's road the lot's north edge stands. */
const LOT_ROAD_GAP = 2;
const LOT_SPACE_PITCH = 2.4;
/** The six plots stand in a row south of HQ, facing it; each is a 12 m by 10 m block. */
export const PLOT_IDS = [
  'art-room',
  'archive',
  'recycling-yard',
  'auditors-office',
  'performance-review-office',
  'qa-lab',
] as const;
export const PLOT_HALF = { width: 6, depth: 5 };
const PLOT_Z = 60;
const PLOT_PITCH = 20;
/** The warehouse and airfield stand at least this far out. */
export const OUTLYING_RADIUS = 120;

/** The shed: 10 m wide, 6 m deep, open front facing HQ. */
export const WAREHOUSE_HALF = { width: 5, depth: 3 };
/** The strip: 6 m wide, 44 m long along its local z. */
export const STRIP_HALF = { width: 3, length: 22 };
const AIRFIELD_CLEARANCE = 3;
/** The review office: 10 m wide, 7 m deep, front facing HQ. */
export const REVIEW_OFFICE_HALF = { width: 5, depth: 3.5 };

/**
 * The check yard: 17 m wide, 26 m deep. In its local frame the bays stand in a row along x at
 * `CHECK_BAY_Z`, and the queue runs from `CHECK_QUEUE_Z` towards local +z (facing HQ) every
 * `CHECK_QUEUE_PITCH` m, so the first car waits next to the bays.
 */
export const CHECK_YARD_HALF = { width: 8.5, depth: 13 };
export const CHECK_BAY_Z = -8;
export const CHECK_BAY_PITCH = 5.5;
export const CHECK_QUEUE_Z = -1;
export const CHECK_QUEUE_PITCH = 3;

/** The Laya desk: 5 m wide, 3 m deep, its front towards HQ. */
export const LAYA_DESK_HALF = { width: 2.5, depth: 1.5 };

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

/** True if `f` clears HQ, every factory and every road by `AIRFIELD_CLEARANCE`. */
function clearOfTown(
  f: Footprint,
  hq: Footprint,
  factories: readonly { footprint: Footprint }[],
  roads: readonly TownRoad[],
): boolean {
  if (footprintsOverlap(f, hq, 2 * AIRFIELD_CLEARANCE)) return false;
  if (factories.some((o) => footprintsOverlap(f, o.footprint, 2 * AIRFIELD_CLEARANCE))) return false;
  return roads.every((r) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(r.to.x - r.from.x, r.to.z - r.from.z)));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const p = { x: r.from.x + (r.to.x - r.from.x) * t, z: r.from.z + (r.to.z - r.from.z) * t };
      if (distanceToFootprint(p, f) < ROAD_WIDTH / 2 + AIRFIELD_CLEARANCE) return false;
    }
    return true;
  });
}

/**
 * The first free spot for a footprint of the given half sizes: rings outward from `startRadius`,
 * angles round each ring. Deterministic, and it always ends: far enough out nothing is in the way.
 */
function findSpot(
  halfWidth: number,
  halfDepth: number,
  startRadius: number,
  yawAt: (angle: number) => number,
  ok: (f: Footprint) => boolean,
): Footprint {
  for (let radius = startRadius; ; radius += 4) {
    const steps = Math.max(12, Math.ceil((radius * Math.PI * 2) / 6));
    for (let k = 0; k < steps; k++) {
      const angle = (k / steps) * Math.PI * 2;
      const f: Footprint = {
        centre: { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius },
        halfWidth,
        halfDepth,
        yaw: yawAt(angle),
      };
      if (ok(f)) return f;
    }
  }
}

/** Warehouse near HQ (open front towards it), strip further out; neither touches HQ, factories or roads. */
function planAirfield(
  hq: Footprint,
  factories: readonly { footprint: Footprint }[],
  roads: readonly TownRoad[],
  startRadius: number,
): Airfield {
  const warehouse = findSpot(
    WAREHOUSE_HALF.width,
    WAREHOUSE_HALF.depth,
    startRadius,
    // Local +z faces HQ, as a factory's does.
    (a) => Math.atan2(-Math.cos(a), -Math.sin(a)),
    (f) => clearOfTown(f, hq, factories, roads),
  );
  const strip = findSpot(
    STRIP_HALF.width,
    STRIP_HALF.length,
    Math.hypot(warehouse.centre.x, warehouse.centre.z) + 12,
    // Local z runs along the length, tangent to the ring.
    (a) => Math.atan2(-Math.sin(a), Math.cos(a)),
    (f) =>
      clearOfTown(f, hq, factories, roads) &&
      !footprintsOverlap(f, warehouse, 2 * AIRFIELD_CLEARANCE),
  );
  // The plane parks near the strip's -z end and heads along +z.
  const [, heading] = axes(strip);
  const back = strip.halfDepth - 4;
  const park = { x: strip.centre.x - heading.x * back, z: strip.centre.z - heading.z * back };
  return { warehouse, strip, park, heading };
}

/** The check yard: clear of HQ, factories, roads and the airfield. */
function planCheckYard(
  hq: Footprint,
  factories: readonly { footprint: Footprint }[],
  roads: readonly TownRoad[],
  airfield: Airfield,
): Footprint {
  return findSpot(
    CHECK_YARD_HALF.width,
    CHECK_YARD_HALF.depth,
    hq.halfWidth + 6,
    // Local +z faces HQ, as the warehouse's does.
    (a) => Math.atan2(-Math.cos(a), -Math.sin(a)),
    (f) =>
      clearOfTown(f, hq, factories, roads) &&
      !footprintsOverlap(f, airfield.warehouse, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, airfield.strip, 2 * AIRFIELD_CLEARANCE),
  );
}

/** The review office: clear of HQ, factories, roads, the airfield and the check yard. */
function planReviewOffice(
  hq: Footprint,
  factories: readonly { footprint: Footprint }[],
  roads: readonly TownRoad[],
  airfield: Airfield,
  checkYard: Footprint,
): Footprint {
  return findSpot(
    REVIEW_OFFICE_HALF.width,
    REVIEW_OFFICE_HALF.depth,
    hq.halfWidth + 6,
    // Local +z faces HQ, as the warehouse's does.
    (a) => Math.atan2(-Math.cos(a), -Math.sin(a)),
    (f) =>
      clearOfTown(f, hq, factories, roads) &&
      !footprintsOverlap(f, airfield.warehouse, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, airfield.strip, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, checkYard, 2 * AIRFIELD_CLEARANCE),
  );
}

/** The Laya desk: close to HQ, clear of factories, roads, the airfield, the check yard and the review office. */
function planLayaDesk(
  hq: Footprint,
  factories: readonly { footprint: Footprint }[],
  roads: readonly TownRoad[],
  airfield: Airfield,
  checkYard: Footprint,
  reviewOffice: Footprint,
): Footprint {
  return findSpot(
    LAYA_DESK_HALF.width,
    LAYA_DESK_HALF.depth,
    hq.halfWidth + 4,
    (a) => Math.atan2(-Math.cos(a), -Math.sin(a)),
    (f) =>
      clearOfTown(f, hq, factories, roads) &&
      !footprintsOverlap(f, airfield.warehouse, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, airfield.strip, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, checkYard, 2 * AIRFIELD_CLEARANCE) &&
      !footprintsOverlap(f, reviewOffice, 2 * AIRFIELD_CLEARANCE),
  );
}

/** Gate A and Gate B on HQ's edge, and the lot beside Gate B. */
function planGatesAndLot(hq: Footprint): { gates: TownPlan['gates']; lot: ParkingLot } {
  const a: Footprint = {
    centre: { x: GATE_A_X, z: -(hq.halfDepth + GATE_GAP + GATE_HALF.depth) },
    halfWidth: GATE_HALF.width,
    halfDepth: GATE_HALF.depth,
    yaw: 0,
  };
  // Turned a quarter so its local +z points east, out of HQ's east wall.
  const b: Footprint = {
    centre: { x: hq.halfWidth + GATE_GAP + GATE_HALF.depth, z: 0 },
    halfWidth: GATE_HALF.width,
    halfDepth: GATE_HALF.depth,
    yaw: Math.PI / 2,
  };
  const footprint: Footprint = {
    centre: { x: b.centre.x + GATE_HALF.depth + 0.4 + LOT_HALF.width, z: LOT_ROAD_GAP + LOT_HALF.depth },
    halfWidth: LOT_HALF.width,
    halfDepth: LOT_HALF.depth,
    yaw: 0,
  };
  const spaces: Vec2[] = [];
  for (const row of [-1, 1]) {
    for (let i = 0; i < PARKING_SPACES / 2; i++) {
      spaces.push({
        x: footprint.centre.x - LOT_HALF.width + LOT_SPACE_PITCH / 2 + i * LOT_SPACE_PITCH,
        z: footprint.centre.z + row * (LOT_HALF.depth / 2),
      });
    }
  }
  return { gates: { a, b }, lot: { footprint, spaces } };
}

/** The six plots in a row, and the road that runs from each straight to HQ. */
function planPlots(): { plots: TownPlan['plots']; roads: TownRoad[] } {
  const plots = PLOT_IDS.map((id, i) => ({
    id: id as string,
    footprint: {
      centre: { x: (i - (PLOT_IDS.length - 1) / 2) * PLOT_PITCH, z: PLOT_Z },
      halfWidth: PLOT_HALF.width,
      halfDepth: PLOT_HALF.depth,
      yaw: 0,
    } satisfies Footprint,
  }));
  const roads = plots.map((plot): TownRoad => {
    const { x, z } = plot.footprint.centre;
    const distance = Math.hypot(x, z);
    return {
      factoryId: plot.id,
      from: { x, z },
      to: { x: (x / distance) * ROAD_HQ_GAP, z: (z / distance) * ROAD_HQ_GAP },
    };
  });
  return { plots, roads };
}

/** A string that changes exactly when the set of factories or any slot changes. */
export function placementsKey(placements: readonly FactoryPlacement[]): string {
  return placements
    .map((p) => `${p.factoryId}:${p.slot}`)
    .sort()
    .join('|');
}

export function planTown(placements: readonly FactoryPlacement[]): TownPlan {
  const hq = HQ_FOOTPRINT;
  const factories = placements.map((p) => ({ factoryId: p.factoryId, footprint: factoryFootprint(p) }));
  const factoryRoads = placements.map(roadFor);
  const { gates, lot } = planGatesAndLot(hq);
  const { plots, roads: plotRoads } = planPlots();
  // What everything else keeps clear of: the factories, the lot, the gates and the plots.
  const fixed = [
    ...factories,
    { footprint: lot.footprint },
    { footprint: gates.a },
    { footprint: gates.b },
    ...plots,
  ];
  const roads = [...factoryRoads, ...plotRoads];
  const airfield = planAirfield(hq, fixed, roads, Math.max(OUTLYING_RADIUS, townRadius(placements) + 14));
  const checkYard = planCheckYard(hq, fixed, roads, airfield);
  const reviewOffice = planReviewOffice(hq, fixed, roads, airfield, checkYard);
  const layaDesk = planLayaDesk(hq, fixed, roads, airfield, checkYard, reviewOffice);

  const blocked = (p: Vec2, clearance: number): boolean =>
    roads.some((r) => distanceToSegment(p, r.from, r.to) < ROAD_WIDTH / 2 + clearance) ||
    distanceToFootprint(p, hq) < clearance ||
    distanceToFootprint(p, airfield.warehouse) < clearance ||
    distanceToFootprint(p, airfield.strip) < clearance ||
    distanceToFootprint(p, checkYard) < clearance ||
    distanceToFootprint(p, reviewOffice) < clearance ||
    distanceToFootprint(p, layaDesk) < clearance ||
    fixed.some((f) => distanceToFootprint(p, f.footprint) < clearance);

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

  return {
    hq,
    factories,
    roads: factoryRoads,
    lamps,
    trees,
    airfield,
    checkYard,
    reviewOffice,
    layaDesk,
    gates,
    lot,
    plots,
  };
}

/** Radius of the circle round HQ that holds every factory, for camera framing. */
export function townRadius(placements: readonly FactoryPlacement[]): number {
  return Math.max(
    HQ_FOOTPRINT.halfWidth,
    ...placements.map((p) => Math.hypot(p.position.x, p.position.z) + FACTORY_HALF_WIDTH),
  );
}
