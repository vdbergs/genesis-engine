/**
 * The greybox town as plain data: every building's id, type, position and size, and the
 * road graph with HQ as the hub. Built from the same `placeFactories` and `planTown` the
 * visual client draws, so tests, the server and the client share one source.
 */
import { placeFactories, type FactoryPlacement } from './layout.js';
import { ROAD_HQ_GAP, ROAD_WIDTH } from './road-consts.js';
import {
  HQ_FOOTPRINT,
  distanceToFootprint,
  planTown,
  type Footprint,
  type Vec2,
} from './town.js';

export type BuildingType = 'hq' | 'factory' | 'warehouse' | 'airstrip' | 'gate' | 'parking' | 'plot';

export interface TownBuilding {
  id: string;
  type: BuildingType;
  position: Vec2;
  size: { width: number; depth: number };
  yaw: number;
  /** The centre of each parking bay (the lot only). */
  spaces?: Vec2[];
}

/** A road between two buildings, with its end points on the ground. */
export interface TownLayoutRoad {
  from: string;
  to: string;
  a: Vec2;
  b: Vec2;
}

export interface TownLayout {
  buildings: TownBuilding[];
  roads: TownLayoutRoad[];
}

export const HQ_ID = 'hq';
export const WAREHOUSE_ID = 'warehouse';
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

const SPOKE_STEP = 0.25;

/** How far from a footprint's centre, going along (ux, uz), its edge lies. */
function edgeDistance(f: Footprint, ux: number, uz: number): number {
  let out = 0;
  while (distanceToFootprint({ x: f.centre.x + ux * out, z: f.centre.z + uz * out }, f) <= 0) out += SPOKE_STEP;
  return out;
}

/**
 * A road on the line between two footprints' centres: it leaves `f` at its edge and ends at
 * `g`'s edge, or `ROAD_HQ_GAP` short of HQ's centre where the roads meet its plinth.
 */
function roadBetween(fromId: string, f: Footprint, toId: string, g: Footprint): TownLayoutRoad {
  const dx = g.centre.x - f.centre.x;
  const dz = g.centre.z - f.centre.z;
  const distance = Math.hypot(dx, dz);
  const ux = dx / distance;
  const uz = dz / distance;
  const out = edgeDistance(f, ux, uz);
  const back = toId === HQ_ID ? ROAD_HQ_GAP : edgeDistance(g, -ux, -uz);
  return {
    from: fromId,
    to: toId,
    a: { x: f.centre.x + ux * out, z: f.centre.z + uz * out },
    b: { x: g.centre.x - ux * back, z: g.centre.z - uz * back },
  };
}

/** Whether a road runs clear of every footprint in `obstacles`. */
function roadIsClear(road: TownLayoutRoad, obstacles: readonly Footprint[]): boolean {
  const length = Math.hypot(road.b.x - road.a.x, road.b.z - road.a.z);
  const steps = Math.max(1, Math.ceil(length / SPOKE_STEP));
  for (let k = 0; k <= steps; k++) {
    const p = {
      x: road.a.x + ((road.b.x - road.a.x) * k) / steps,
      z: road.a.z + ((road.b.z - road.a.z) * k) / steps,
    };
    if (obstacles.some((o) => distanceToFootprint(p, o) <= ROAD_WIDTH / 2)) return false;
  }
  return true;
}

/**
 * The road that links an airfield building into the graph: straight to HQ when that is clear,
 * otherwise to the nearest building it can reach without crossing another (that one has its
 * own road, so the graph still leads to HQ).
 */
function spokeFor(
  id: string,
  f: Footprint,
  targets: readonly { id: string; footprint: Footprint }[],
  all: readonly { id: string; footprint: Footprint }[],
): TownLayoutRoad {
  const hq = { id: HQ_ID, footprint: HQ_FOOTPRINT };
  const nearest = [...targets].sort(
    (p, q) =>
      Math.hypot(p.footprint.centre.x - f.centre.x, p.footprint.centre.z - f.centre.z) -
      Math.hypot(q.footprint.centre.x - f.centre.x, q.footprint.centre.z - f.centre.z),
  );
  for (const t of [hq, ...nearest]) {
    const road = roadBetween(id, f, t.id, t.footprint);
    const others = all.filter((o) => o.id !== id && o.id !== t.id).map((o) => o.footprint);
    if (roadIsClear(road, others)) return road;
  }
  return roadBetween(id, f, HQ_ID, HQ_FOOTPRINT);
}

/** The layout for the given factory placements. */
export function townLayoutFor(placements: readonly FactoryPlacement[]): TownLayout {
  const plan = planTown(placements);
  const { warehouse, strip } = plan.airfield;
  const buildings: TownBuilding[] = [
    building(HQ_ID, 'hq', HQ_FOOTPRINT),
    ...plan.factories.map((f) => building(f.factoryId, 'factory', f.footprint)),
    building(WAREHOUSE_ID, 'warehouse', warehouse),
    building(AIRSTRIP_ID, 'airstrip', strip),
    building(GATE_A_ID, 'gate', plan.gates.a),
    building(GATE_B_ID, 'gate', plan.gates.b),
    { ...building(PARKING_ID, 'parking', plan.lot.footprint), spaces: plan.lot.spaces.map((v) => ({ ...v })) },
    ...plan.plots.map((p) => building(p.id, 'plot', p.footprint)),
  ];
  const factories = plan.factories.map((f) => ({ id: f.factoryId, footprint: f.footprint }));
  const all = [
    { id: HQ_ID, footprint: HQ_FOOTPRINT },
    ...factories,
    { id: WAREHOUSE_ID, footprint: warehouse },
    { id: AIRSTRIP_ID, footprint: strip },
    { id: PARKING_ID, footprint: plan.lot.footprint },
    ...plan.plots,
    // Not a building of the layout, but roads keep out of it.
    { id: 'check-yard', footprint: plan.checkYard },
    { id: 'laya-desk', footprint: plan.layaDesk },
  ];
  const warehouseRoad = spokeFor(WAREHOUSE_ID, warehouse, factories, all);
  const roads: TownLayoutRoad[] = [
    ...plan.roads.map((r): TownLayoutRoad => {
      const own = { from: r.factoryId, to: HQ_ID, a: r.from, b: r.to };
      const obstacles = all.filter((o) => o.id !== r.factoryId && o.id !== HQ_ID).map((o) => o.footprint);
      if (roadIsClear(own, obstacles)) return own;
      // Its straight road runs through another factory or the lot: link to a nearer factory, or
      // to the lot (its road leads to Gate B), instead (no cycles).
      const self = factories.find((f) => f.id === r.factoryId)!;
      const inner = factories.filter(
        (f) =>
          f.id !== self.id &&
          Math.hypot(f.footprint.centre.x, f.footprint.centre.z) < Math.hypot(self.footprint.centre.x, self.footprint.centre.z),
      );
      return spokeFor(self.id, self.footprint, [...inner, { id: PARKING_ID, footprint: plan.lot.footprint }], all);
    }),
    warehouseRoad,
    // The gates are HQ's entrances; the lot's road leads to the staff gate.
    roadBetween(GATE_A_ID, plan.gates.a, HQ_ID, HQ_FOOTPRINT),
    roadBetween(GATE_B_ID, plan.gates.b, HQ_ID, HQ_FOOTPRINT),
    roadBetween(PARKING_ID, plan.lot.footprint, GATE_B_ID, plan.gates.b),
    ...plan.plots.map((p) => spokeFor(p.id, p.footprint, factories, all)),
    spokeFor(AIRSTRIP_ID, strip, [{ id: WAREHOUSE_ID, footprint: warehouse }, ...factories], all),
  ];
  return { buildings, roads };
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
  return reached;
}
