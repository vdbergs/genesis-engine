/**
 * The greybox town as plain data: every building's id, type, position and size, the streets
 * with their crossings and driveways, and the road graph for routing over them. Built from the
 * same `placeFactories` and `planTown` the visual client draws, so tests, the server and the
 * client share one source.
 */
import { placeFactories, type FactoryPlacement } from './layout.js';
import {
  HQ_FOOTPRINT,
  planTown,
  type Footprint,
  type TownCrossing,
  type TownDriveway,
  type TownStreet,
  type Vec2,
} from './town.js';

export type BuildingType = 'hq' | 'factory' | 'warehouse' | 'apron' | 'airstrip' | 'gate' | 'parking' | 'plot';

export interface TownBuilding {
  id: string;
  type: BuildingType;
  position: Vec2;
  size: { width: number; depth: number };
  yaw: number;
  /** The centre of each parking bay (the lot only). */
  spaces?: Vec2[];
}

/**
 * One edge of the routing graph: a street segment between two consecutive nodes, a driveway
 * or a footpath, with its end points on the ground. Nodes are crossings (`cross:h1-v2`),
 * driveway ends (`end:line`) and building doors (the building's id); a building with more than
 * one way in (the apron) has several edges, each with its own end point.
 */
export interface TownLayoutRoad {
  from: string;
  to: string;
  a: Vec2;
  b: Vec2;
}

export interface TownLayout {
  buildings: TownBuilding[];
  /** The routing graph over the streets, driveways and footpaths. */
  roads: TownLayoutRoad[];
  streets: TownStreet[];
  crossings: TownCrossing[];
  driveways: TownDriveway[];
}

export const HQ_ID = 'hq';
export const WAREHOUSE_ID = 'warehouse';
export const APRON_ID = 'apron';
export const AIRSTRIP_ID = 'airstrip';
/** Gate A is HQ's backlog queue entrance; Gate B is the staff gate beside the parking lot. */
export const GATE_A_ID = 'gate-a';
export const GATE_B_ID = 'gate-b';
export const PARKING_ID = 'parking';

function building(id: string, type: BuildingType, f: Footprint): TownBuilding {
  return {
    id,
    type,
    position: { x: f.centre.x, z: f.centre.z },
    size: { width: f.halfWidth * 2, depth: f.halfDepth * 2 },
    // Adding 0 turns a -0 yaw into 0, so the layout survives a JSON round trip unchanged.
    yaw: f.yaw + 0,
  };
}

const EPSILON = 1e-6;

function samePoint(p: Vec2, q: Vec2): boolean {
  return Math.abs(p.x - q.x) < EPSILON && Math.abs(p.z - q.z) < EPSILON;
}

/** Whether `p` lies on the straight street `s`. */
function onStreet(p: Vec2, s: TownStreet): boolean {
  const withinX = p.x >= Math.min(s.a.x, s.b.x) - EPSILON && p.x <= Math.max(s.a.x, s.b.x) + EPSILON;
  const withinZ = p.z >= Math.min(s.a.z, s.b.z) - EPSILON && p.z <= Math.max(s.a.z, s.b.z) + EPSILON;
  return withinX && withinZ && (Math.abs(p.x - s.a.x) < EPSILON || Math.abs(p.z - s.a.z) < EPSILON);
}

/**
 * The routing graph: street segments between consecutive crossings and driveway ends, every
 * driveway from its door to its street, the cargo road, and the footpaths between the gates and
 * the lot. HQ has the one HQ road and nothing else.
 */
function roadGraph(
  streets: readonly TownStreet[],
  crossings: readonly TownCrossing[],
  driveways: readonly TownDriveway[],
  buildings: readonly TownBuilding[],
): TownLayoutRoad[] {
  const roads: TownLayoutRoad[] = [];
  const seen = new Set<string>();
  const link = (from: string, to: string, a: Vec2, b: Vec2): void => {
    if (from === to || seen.has(`${from}|${to}`) || seen.has(`${to}|${from}`)) return;
    seen.add(`${from}|${to}`);
    roads.push({ from, to, a: { ...a }, b: { ...b } });
  };
  // The node a driveway joins: a crossing it ends in, the apron for the taxiway, else its own end.
  const endNode = (d: TownDriveway): string => {
    if (d.street === 'taxiway') return APRON_ID;
    return crossings.find((c) => samePoint(c.at, d.end))?.id ?? `end:${d.building}`;
  };
  // The cargo road, the airport road and the taxiway are linked by their driveways, not by node lists.
  const gridStreets = streets.filter((s) => s.id !== 'cargo' && s.id !== 'airport' && s.id !== 'taxiway');
  const pointsOnStreets = new Map<string, { id: string; at: Vec2 }[]>(gridStreets.map((s) => [s.id, []]));
  const addToStreets = (id: string, at: Vec2): void => {
    for (const s of gridStreets) if (onStreet(at, s)) pointsOnStreets.get(s.id)!.push({ id, at });
  };
  for (const c of crossings) addToStreets(c.id, c.at);
  for (const d of driveways) {
    link(d.building, endNode(d), d.door, d.end);
    if (d.street !== 'taxiway') addToStreets(endNode(d), d.end);
  }
  for (const s of gridStreets) {
    const horizontal = s.a.z === s.b.z;
    const points = [...new Map(pointsOnStreets.get(s.id)!.map((p) => [p.id, p])).values()].sort((p, q) =>
      horizontal ? p.at.x - q.at.x : p.at.z - q.at.z,
    );
    for (let i = 0; i + 1 < points.length; i++) {
      link(points[i]!.id, points[i + 1]!.id, points[i]!.at, points[i + 1]!.at);
    }
  }
  // The cargo road continues south from the warehouse driveway, across the north street, to the apron.
  const cargo = streets.find((s) => s.id === 'cargo');
  const cargoCrossing = crossings.find((c) => c.streets[1] === 'cargo');
  if (cargo && cargoCrossing) link(cargoCrossing.id, APRON_ID, cargoCrossing.at, cargo.b);
  // The gates are doors on HQ's walls: Gate A reaches Gate B along the wall, and a footpath from
  // Gate B crosses the west street to the lot.
  const at = (id: string): TownBuilding => buildings.find((b) => b.id === id)!;
  const lot = at(PARKING_ID);
  link(GATE_A_ID, GATE_B_ID, at(GATE_A_ID).position, at(GATE_B_ID).position);
  link(GATE_B_ID, PARKING_ID, at(GATE_B_ID).position, {
    x: lot.position.x - lot.size.width / 2,
    z: at(GATE_B_ID).position.z,
  });
  return roads;
}

/** The layout for the given factory placements. */
export function townLayoutFor(placements: readonly FactoryPlacement[]): TownLayout {
  const plan = planTown(placements);
  const { warehouse, apron, strip } = plan.airfield;
  const buildings: TownBuilding[] = [
    building(HQ_ID, 'hq', HQ_FOOTPRINT),
    ...plan.factories.map((f) => building(f.factoryId, 'factory', f.footprint)),
    building(WAREHOUSE_ID, 'warehouse', warehouse),
    building(APRON_ID, 'apron', apron),
    building(AIRSTRIP_ID, 'airstrip', strip),
    building(GATE_A_ID, 'gate', plan.gates.a),
    building(GATE_B_ID, 'gate', plan.gates.b),
    { ...building(PARKING_ID, 'parking', plan.lot.footprint), spaces: plan.lot.spaces.map((v) => ({ ...v })) },
    ...plan.plots.map((p) => building(p.id, 'plot', p.footprint)),
  ];
  const roads = roadGraph(plan.streets, plan.crossings, plan.driveways, buildings);
  return { buildings, roads, streets: plan.streets, crossings: plan.crossings, driveways: plan.driveways };
}

/** The layout for a roster of factory ids; the same ids always give the same layout. */
export function buildTownLayout(ids: readonly string[], previous?: ReadonlyMap<string, number>): TownLayout {
  return townLayoutFor(placeFactories(ids, previous));
}

/**
 * The roster's worker slots, one factory block each: every worker agent in a factory's zones.
 * A factory's first worker slot takes the factory's id (its block is that factory's building,
 * kept while no worker is in, so the factory stays on the map); any further ones are
 * `factory#agent`, a block of their own.
 */
export function workerSlotIds(
  factories: readonly { id: string; zones: readonly { agents: readonly { id: string; role: string }[] }[] }[],
): string[] {
  const ids: string[] = [];
  for (const f of factories) {
    const workers = f.zones.flatMap((z) => z.agents).filter((a) => a.role === 'worker');
    ids.push(f.id);
    for (const a of workers.slice(1)) ids.push(workerSlotId(f.id, a.id));
  }
  return ids;
}

/** The id of a factory's further worker slot. */
export function workerSlotId(factoryId: string, agentId: string): string {
  return `${factoryId}#${agentId}`;
}

/** The factory a worker slot id belongs to, and the worker agent for a further slot. */
export function parseWorkerSlotId(id: string): { factoryId: string; agentId: string | null } {
  const at = id.lastIndexOf('#');
  return at < 0 ? { factoryId: id, agentId: null } : { factoryId: id.slice(0, at), agentId: id.slice(at + 1) };
}

/** The most sticky slots `parsePreviousSlots` keeps, and the highest slot index it accepts. */
export const MAX_PREVIOUS_SLOTS = 256;

/**
 * A client's sticky slot map (`{"id": slot}` JSON) for `placeFactories`. Only whole slot numbers
 * from 0 below `MAX_PREVIOUS_SLOTS`, for ids in `ids`, are kept; anything else is dropped.
 */
export function parsePreviousSlots(raw: string | null, ids: readonly string[]): Map<string, number> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const known = new Set(ids);
  const previous = new Map<string, number>();
  for (const [id, slot] of Object.entries(parsed)) {
    if (!known.has(id) || !Number.isInteger(slot) || (slot as number) < 0 || (slot as number) >= MAX_PREVIOUS_SLOTS) continue;
    previous.set(id, slot as number);
  }
  return previous.size > 0 ? previous : undefined;
}

/** The ids of every building reachable from HQ along the road graph (HQ included). */
export function townReachability(layout: TownLayout): Set<string> {
  const reached = new Set<string>([HQ_ID]);
  const queue = [HQ_ID];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const r of layout.roads) {
      const next = r.from === at ? r.to : r.to === at ? r.from : null;
      if (next !== null && !reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  // The walk passes through crossings and driveway ends; only buildings are reported.
  const buildingIds = new Set(layout.buildings.map((b) => b.id));
  return new Set([...reached].filter((id) => buildingIds.has(id)));
}
