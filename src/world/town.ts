/**
 * Town plan: where HQ, the lines, the plots, the streets and the trees stand. Pure maths on
 * top of the slot layout, so tests can check it without a scene. The town is a street grid:
 * HQ sits on the outside corner (south-west) with its one road and the parking lot beside it,
 * the lines stand in the middle, and every building has one driveway onto its street.
 */
import type { FactoryPlacement } from './layout.js';
import { STREET_WIDTH } from './road-consts.js';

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

/** HQ's block: 16 by 12 m, axis aligned, on the south-west corner of the town. */
export const HQ_FOOTPRINT: Footprint = { centre: { x: -75.9, z: 41.4 }, halfWidth: 8, halfDepth: 6, yaw: 0 };
/** A line: 16 m wide, 9 m deep across its door. */
const FACTORY_HALF_WIDTH = 8;
const FACTORY_HALF_DEPTH = 4.5;

/** A line's driveway, from its door to its street, as the drawing code takes it. */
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

/** A street: a straight strip between two points, `width` wide. */
export interface TownStreet {
  id: string;
  a: Vec2;
  b: Vec2;
  width: number;
}

export type Approach = 'north' | 'south' | 'east' | 'west';

/** Where two streets cross, with a stop sign (at `at`) on every approach. */
export interface TownCrossing {
  id: string;
  at: Vec2;
  streets: [string, string];
  stops: { approach: Approach; at: Vec2 }[];
}

/** A building's one driveway: from its door to the point on its street where it joins. */
export interface TownDriveway {
  building: string;
  street: string;
  door: Vec2;
  end: Vec2;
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
  /** The Laya decision desk beside HQ. */
  layaDesk: Footprint;
  /** Gate A (the backlog queue) and Gate B (the staff gate), on HQ's edge. */
  gates: { a: Footprint; b: Footprint };
  /** The staff parking lot beside Gate B. */
  lot: ParkingLot;
  /** The plots: art room, archive, QA lab, recycling yard, auditor's, review office, canteen, and the spare line plots. */
  plots: { id: string; footprint: Footprint }[];
  streets: TownStreet[];
  crossings: TownCrossing[];
  driveways: TownDriveway[];
}

/** The parking lot: its block and the centre of each of its spaces. */
export interface ParkingLot {
  footprint: Footprint;
  spaces: Vec2[];
}

/** The warehouse, the apron beside the runway and the runway with the plane parked at its north end. */
export interface Airfield {
  warehouse: Footprint;
  apron: Footprint;
  strip: Footprint;
  /** Where the plane parks, and the unit direction it taxis and takes off along. */
  park: Vec2;
  heading: Vec2;
}

/** A gate: 4 m wide, 2 m deep, a hair outside HQ's edge. */
export const GATE_HALF = { width: 2, depth: 1 };
const GATE_GAP = 0.2;
/** Gate A stands in HQ's north wall, this far west of its centre (the HQ road is east of it); Gate B faces east from its east wall. */
const GATE_A_DX = -4;
/** Where HQ's one road leaves its north wall. */
const HQ_ROAD_X = -71;
/** The lot: 20 spaces in 2 rows of 10, north driveway onto the south street. */
export const PARKING_SPACES = 20;
const LOT_HALF = { width: 12, depth: 4 };
const LOT_CENTRE: Vec2 = { x: -26.4, z: 41.1 };
const LOT_SPACE_PITCH = 2.4;
export const PLOT_HALF = { width: 6, depth: 5 };

/** The plots with their fixed centres and the way their door faces. */
const PLOT_SITES = [
  { id: 'art-room', x: -75, z: -57, facing: 'east' },
  { id: 'archive', x: -75, z: -42, facing: 'east' },
  { id: 'recycling-yard', x: -75, z: 6.3, facing: 'east' },
  { id: 'auditors-office', x: 18.9, z: 36.9, facing: 'north' },
  { id: 'performance-review-office', x: 42.3, z: 36.9, facing: 'north' },
  { id: 'qa-lab', x: -75, z: -14.7, facing: 'east' },
  { id: 'canteen', x: -7.5, z: 36.9, facing: 'north' },
] as const;
export const PLOT_IDS = PLOT_SITES.map((s) => s.id);

/** The warehouse: 10 m wide, 6 m deep, its door south onto the north street. */
export const WAREHOUSE_HALF = { width: 5, depth: 3 };
const WAREHOUSE_CENTRE: Vec2 = { x: 78.9, z: -52.5 };
/** The cargo road runs south from the warehouse door to the apron at this x. */
const CARGO_X = 75.4;
/** The apron: 12 by 13.2 m. */
export const APRON_HALF = { width: 6, depth: 6.6 };
const APRON_CENTRE: Vec2 = { x: 70.2, z: -14.1 };
/** The runway: 6 m wide, 60 m long along its local z (north-south). */
export const STRIP_HALF = { width: 3, length: 30 };
const STRIP_CENTRE: Vec2 = { x: 85.5, z: 10 };

/** The check yard: 17 m wide, 26 m deep, south of the lot. */
export const CHECK_YARD_HALF = { width: 8.5, depth: 13 };
export const CHECK_BAY_Z = -8;
export const CHECK_BAY_PITCH = 5.5;
export const CHECK_QUEUE_Z = -1;
export const CHECK_QUEUE_PITCH = 3;
const CHECK_YARD_CENTRE: Vec2 = { x: -40, z: 76 };

/** The Laya desk: 5 m wide, 3 m deep, west of HQ, its front towards HQ. */
export const LAYA_DESK_HALF = { width: 2.5, depth: 1.5 };
const LAYA_DESK_CENTRE: Vec2 = { x: -91, z: 41.4 };

/** The streets: H1 and H2 run west-east, V1-V3 north-south. */
const STREET_X0 = -93;
const STREET_X1 = 96;
const H1_Z = -29.4;
const H2_Z = 18.6;
const H2_X1 = 61.2;
const V_XS = [-54.9, 2.1, 59.1];
const V_Z0 = -64.5;
const V_Z1 = 58.5;
/** From a line's centre to the street its driveway joins, for the north row and for each row beyond. */
const ROW_STREET_DZ = 23.1;
/** Slots per row and the spacing of rows, as `slotPosition` lays them out. */
const SLOTS_PER_ROW = 4;
/** A stop sign stands this far from the crossing's centre. */
const STOP_OFFSET = STREET_WIDTH / 2 + 1;
/** Rows of lines north of the grid's first row get a street of their own; the verticals reach this far past it. */
const VERTICAL_OVERSHOOT = 10;
/** The line slots that are spare plots until a line takes them. */
const SPARE_SLOTS = [6, 7];

/** Props keep this far from streets and buildings. */
const TREE_RADIUS = 1.2;
const TREE_CLEARANCE = 2;
/** Trees grow on a grid this coarse, a deterministic scatter. */
const TREE_GRID = 14;
const TREE_JITTER = 4;

function factoryFootprint(placement: FactoryPlacement): Footprint {
  const { x, z } = placement.position;
  return { centre: { x, z }, halfWidth: FACTORY_HALF_WIDTH, halfDepth: FACTORY_HALF_DEPTH, yaw: 0 };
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

/** Deterministic pseudo-random number in [0, 1) from two integers. */
function noise(i: number, j: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The yaw that turns a footprint's local +z towards HQ. */
function yawTowardsHq(c: Vec2): number {
  return Math.atan2(HQ_FOOTPRINT.centre.x - c.x, HQ_FOOTPRINT.centre.z - c.z);
}

/** Gate A and Gate B on HQ's edge, and the parking lot. */
function planGatesAndLot(hq: Footprint): { gates: TownPlan['gates']; lot: ParkingLot } {
  const a: Footprint = {
    centre: { x: hq.centre.x + GATE_A_DX, z: hq.centre.z - (hq.halfDepth + GATE_GAP + GATE_HALF.depth) },
    halfWidth: GATE_HALF.width,
    halfDepth: GATE_HALF.depth,
    yaw: 0,
  };
  // Turned a quarter so its local +z points east, out of HQ's east wall.
  const b: Footprint = {
    centre: { x: hq.centre.x + hq.halfWidth + GATE_GAP + GATE_HALF.depth, z: hq.centre.z },
    halfWidth: GATE_HALF.width,
    halfDepth: GATE_HALF.depth,
    yaw: Math.PI / 2,
  };
  const footprint: Footprint = { centre: { ...LOT_CENTRE }, halfWidth: LOT_HALF.width, halfDepth: LOT_HALF.depth, yaw: 0 };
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

/** The plots, their doors facing the street. */
function planPlots(): TownPlan['plots'] {
  return PLOT_SITES.map((s) => ({
    id: s.id as string,
    footprint: {
      centre: { x: s.x, z: s.z },
      halfWidth: PLOT_HALF.width,
      halfDepth: PLOT_HALF.depth,
      // East: local +z points east (west column, onto V1); north: it points north (onto H2).
      yaw: s.facing === 'east' ? Math.PI / 2 : Math.PI,
    } satisfies Footprint,
  }));
}

/** The warehouse, apron and runway. */
function planAirfield(): Airfield {
  const warehouse: Footprint = {
    centre: { ...WAREHOUSE_CENTRE },
    halfWidth: WAREHOUSE_HALF.width,
    halfDepth: WAREHOUSE_HALF.depth,
    yaw: 0,
  };
  const apron: Footprint = { centre: { ...APRON_CENTRE }, halfWidth: APRON_HALF.width, halfDepth: APRON_HALF.depth, yaw: 0 };
  const strip: Footprint = { centre: { ...STRIP_CENTRE }, halfWidth: STRIP_HALF.width, halfDepth: STRIP_HALF.length, yaw: 0 };
  // The plane parks near the runway's north end and heads south along it.
  const heading = { x: 0, z: 1 };
  const back = strip.halfDepth - 4;
  const park = { x: strip.centre.x - heading.x * back, z: strip.centre.z - heading.z * back };
  return { warehouse, apron, strip, park, heading };
}

/** The point on a footprint's wall its door is in: `distance` from the centre along its local +z. */
function doorOf(f: Footprint, distance = f.halfDepth): Vec2 {
  const [, fw] = axes(f);
  return { x: f.centre.x + fw.x * distance, z: f.centre.z + fw.z * distance };
}

/** The id of the street north of lines beyond the second row. */
function rowStreetId(row: number): string {
  return `h-row-${row}`;
}

/** The streets, crossings and driveways for these placements. */
function planStreets(
  placements: readonly FactoryPlacement[],
  hq: Footprint,
  lot: ParkingLot,
  plots: TownPlan['plots'],
  airfield: Airfield,
): Pick<TownPlan, 'streets' | 'crossings' | 'driveways'> {
  const maxRow = Math.max(1, ...placements.map((p) => Math.floor(p.slot / SLOTS_PER_ROW)));
  // Row 0 is the north line row (street H1), row 1 the south one (H2); rows 2.. go north, one street each.
  const rowZ = (row: number): number => (row === 0 ? -52.5 : row === 1 ? -7.5 : -52.5 - 45 * (row - 1));
  const extraRows: number[] = [];
  for (let row = 2; row <= maxRow; row++) extraRows.push(row);
  const topZ = extraRows.length > 0 ? rowZ(maxRow) + ROW_STREET_DZ : H1_Z;
  const vZ0 = extraRows.length > 0 ? topZ - VERTICAL_OVERSHOOT : V_Z0;

  const streets: TownStreet[] = [
    { id: 'h1', a: { x: STREET_X0, z: H1_Z }, b: { x: STREET_X1, z: H1_Z }, width: STREET_WIDTH },
    { id: 'h2', a: { x: STREET_X0, z: H2_Z }, b: { x: H2_X1, z: H2_Z }, width: STREET_WIDTH },
    ...extraRows.map((row) => ({
      id: rowStreetId(row),
      a: { x: STREET_X0, z: rowZ(row) + ROW_STREET_DZ },
      b: { x: STREET_X1, z: rowZ(row) + ROW_STREET_DZ },
      width: STREET_WIDTH,
    })),
    ...V_XS.map((x, i) => ({ id: `v${i + 1}`, a: { x, z: vZ0 }, b: { x, z: V_Z1 }, width: STREET_WIDTH })),
  ];
  const horizontals = streets.filter((s) => s.a.z === s.b.z);
  const verticals = streets.filter((s) => s.a.x === s.b.x);

  const crossings: TownCrossing[] = [];
  const addCrossing = (h: TownStreet, v: TownStreet, at: Vec2): void => {
    crossings.push({
      id: `cross:${h.id}-${v.id}`,
      at,
      streets: [h.id, v.id],
      stops: [
        { approach: 'north', at: { x: at.x, z: at.z - STOP_OFFSET } },
        { approach: 'south', at: { x: at.x, z: at.z + STOP_OFFSET } },
        { approach: 'west', at: { x: at.x - STOP_OFFSET, z: at.z } },
        { approach: 'east', at: { x: at.x + STOP_OFFSET, z: at.z } },
      ],
    });
  };
  for (const h of horizontals) {
    for (const v of verticals) {
      if (v.a.x >= Math.min(h.a.x, h.b.x) && v.a.x <= Math.max(h.a.x, h.b.x)) addCrossing(h, v, { x: v.a.x, z: h.a.z });
    }
  }

  const cargo: TownStreet = {
    id: 'cargo',
    a: { x: CARGO_X, z: airfield.warehouse.centre.z + airfield.warehouse.halfDepth },
    b: { x: CARGO_X, z: airfield.apron.centre.z - airfield.apron.halfDepth },
    width: STREET_WIDTH,
  };
  const h1 = streets[0]!;
  addCrossing(h1, cargo, { x: CARGO_X, z: H1_Z });
  const airport: TownStreet = {
    id: 'airport',
    a: { x: V_XS[2]!, z: airfield.apron.centre.z },
    b: { x: airfield.apron.centre.x - airfield.apron.halfWidth, z: airfield.apron.centre.z },
    width: STREET_WIDTH,
  };
  const taxiway: TownStreet = {
    id: 'taxiway',
    a: { x: airfield.apron.centre.x + airfield.apron.halfWidth, z: airfield.apron.centre.z },
    b: { x: airfield.strip.centre.x - airfield.strip.halfWidth, z: airfield.apron.centre.z },
    width: STREET_WIDTH,
  };
  streets.push(cargo, airport, taxiway);

  const driveways: TownDriveway[] = [];
  const south = (id: string, f: Footprint, street: string, z: number): void => {
    const door = doorOf(f);
    driveways.push({ building: id, street, door, end: { x: door.x, z } });
  };
  for (const p of placements) {
    const f = factoryFootprint(p);
    const row = Math.floor(p.slot / SLOTS_PER_ROW);
    south(p.factoryId, f, row === 0 ? 'h1' : row === 1 ? 'h2' : rowStreetId(row), row === 0 ? H1_Z : row === 1 ? H2_Z : rowZ(row) + ROW_STREET_DZ);
  }
  // Spare line plots stand where no line has taken the slot; they get the same driveway.
  for (const plot of plots) {
    if (PLOT_IDS.includes(plot.id as (typeof PLOT_IDS)[number])) {
      const door = doorOf(plot.footprint);
      const east = Math.abs(Math.sin(plot.footprint.yaw)) > 0.5;
      driveways.push({
        building: plot.id,
        street: east ? 'v1' : 'h2',
        door,
        end: east ? { x: V_XS[0]!, z: door.z } : { x: door.x, z: H2_Z },
      });
    } else {
      south(plot.id, plot.footprint, 'h2', H2_Z);
    }
  }
  driveways.push(
    { building: 'hq', street: 'h2', door: { x: HQ_ROAD_X, z: hq.centre.z - hq.halfDepth }, end: { x: HQ_ROAD_X, z: H2_Z } },
    {
      building: 'parking',
      street: 'h2',
      door: { x: lot.footprint.centre.x, z: lot.footprint.centre.z - lot.footprint.halfDepth },
      end: { x: lot.footprint.centre.x, z: H2_Z },
    },
    {
      building: 'warehouse',
      street: 'cargo',
      door: { x: CARGO_X, z: cargo.a.z },
      end: { x: CARGO_X, z: H1_Z },
    },
    { building: 'apron', street: 'airport', door: airport.b, end: airport.a },
    { building: 'airstrip', street: 'taxiway', door: taxiway.b, end: taxiway.a },
  );
  return { streets, crossings, driveways };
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
  const { gates, lot } = planGatesAndLot(hq);
  const taken = new Set(placements.map((p) => p.slot));
  const plots = [
    ...planPlots(),
    // Lines 7 and 8 are empty plots until a line takes their slot.
    ...SPARE_SLOTS.filter((s) => !taken.has(s)).map((s) => ({
      id: `line-${s + 1}-spare`,
      footprint: {
        centre: { x: spareX(s), z: -7.5 },
        halfWidth: FACTORY_HALF_WIDTH,
        halfDepth: FACTORY_HALF_DEPTH,
        yaw: 0,
      } satisfies Footprint,
    })),
  ];
  const airfield = planAirfield();
  const checkYard: Footprint = {
    centre: { ...CHECK_YARD_CENTRE },
    halfWidth: CHECK_YARD_HALF.width,
    halfDepth: CHECK_YARD_HALF.depth,
    yaw: yawTowardsHq(CHECK_YARD_CENTRE),
  };
  const layaDesk: Footprint = {
    centre: { ...LAYA_DESK_CENTRE },
    halfWidth: LAYA_DESK_HALF.width,
    halfDepth: LAYA_DESK_HALF.depth,
    yaw: yawTowardsHq(LAYA_DESK_CENTRE),
  };
  const net = planStreets(placements, hq, lot, plots, airfield);

  const fixed = [
    hq,
    ...factories.map((f) => f.footprint),
    lot.footprint,
    gates.a,
    gates.b,
    ...plots.map((p) => p.footprint),
    airfield.warehouse,
    airfield.apron,
    airfield.strip,
    checkYard,
    layaDesk,
  ];
  const blocked = (p: Vec2, clearance: number): boolean =>
    net.streets.some((s) => distanceToSegment(p, s.a, s.b) < s.width / 2 + clearance) ||
    net.driveways.some((d) => distanceToSegment(p, d.door, d.end) < STREET_WIDTH / 2 + clearance) ||
    fixed.some((f) => distanceToFootprint(p, f) < clearance);

  // Trees: a jittered grid across the town, out of the way of streets and buildings.
  const zs = [...fixed.map((f) => f.centre.z), ...net.streets.flatMap((s) => [s.a.z, s.b.z])];
  const zMin = Math.min(...zs) - 20;
  const zMax = Math.max(...zs) + 20;
  const cellsX = Math.ceil(120 / TREE_GRID);
  const trees: TownProp[] = [];
  for (let i = -cellsX; i <= cellsX; i++) {
    for (let j = Math.floor(zMin / TREE_GRID); j <= Math.ceil(zMax / TREE_GRID); j++) {
      const p = {
        x: i * TREE_GRID + (noise(i, j) - 0.5) * 2 * TREE_JITTER,
        z: j * TREE_GRID + (noise(j + 91, i - 17) - 0.5) * 2 * TREE_JITTER,
      };
      if (p.z < zMin || p.z > zMax) continue;
      if (noise(i + 7, j + 3) < 0.4) continue;
      if (blocked(p, TREE_RADIUS + TREE_CLEARANCE)) continue;
      trees.push({ name: `tree-${i}-${j}`, ...p });
    }
  }

  return {
    hq,
    factories,
    roads: net.driveways
      .filter((d) => factories.some((f) => f.factoryId === d.building))
      .map((d) => ({ factoryId: d.building, from: d.door, to: d.end })),
    lamps: [],
    trees,
    airfield,
    checkYard,
    layaDesk,
    gates,
    lot,
    plots,
    ...net,
  };
}

/** The x of a line slot in the south row (the spare plots' x). */
function spareX(slot: number): number {
  return slot === 6 ? 18.9 : 42.3;
}

/** Radius of the circle round the origin that holds HQ and every line, for camera framing. */
export function townRadius(placements: readonly FactoryPlacement[]): number {
  return Math.max(
    Math.hypot(HQ_FOOTPRINT.centre.x, HQ_FOOTPRINT.centre.z) + HQ_FOOTPRINT.halfWidth,
    ...placements.map((p) => Math.hypot(p.position.x, p.position.z) + FACTORY_HALF_WIDTH),
  );
}

/** Radius of the circle round the origin that holds the whole town, outlying sites included, for camera framing. */
export function wholeTownRadius(plan: TownPlan, placements: readonly FactoryPlacement[]): number {
  const far = (f: Footprint): number => Math.hypot(f.centre.x, f.centre.z) + Math.max(f.halfWidth, f.halfDepth);
  return Math.max(
    townRadius(placements),
    far(plan.airfield.warehouse),
    far(plan.airfield.apron),
    far(plan.airfield.strip),
    far(plan.lot.footprint),
    far(plan.checkYard),
    ...plan.plots.map((p) => far(p.footprint)),
  );
}
