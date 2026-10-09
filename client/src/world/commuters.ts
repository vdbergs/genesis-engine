/**
 * Commuters: one worker per active build session, walking the roads between HQ and
 * the factory of the ticket it works on. Pure state-to-animation logic: the road
 * graph, which workers there should be and where each is headed, and a tracker that
 * walks them. No WebGL in here.
 */

import type { Factory } from '@world/types';
import type { BoardData } from '../data/board-api';
import type { FactoryPlacement } from './layout';
import type { TownPlan, TownStreet, Vec2 } from './town';
import { makeRoute, pointAt, VisitTimeline, type Route } from './visits';

/** A worker strolls: slower than a car, a little slower than the cleaning crew. */
export const COMMUTER_SPEED = 3;

/** The node at the middle of HQ, where every road starts. */
export const HQ_NODE = 'hq';
/** Gate A (the backlog queue's entrance), Gate B (the staff gate) and the lot beside it. */
export const GATE_A_NODE = 'door:a';
export const GATE_B_NODE = 'door:b';
export const LOT_NODE = 'yard:lot';

export interface RoadGraph {
  nodes: Map<string, Vec2>;
  /** Undirected edges, as `a|b` keys in both orders. */
  edges: Set<string>;
}

const edgeKey = (a: string, b: string): string => `${a}|${b}`;

export function hasEdge(graph: RoadGraph, a: string, b: string): boolean {
  return graph.edges.has(edgeKey(a, b));
}

const SAME = 1e-6;

/** Whether `p` lies on the straight street `s`. */
function onStreet(p: Vec2, s: TownStreet): boolean {
  const withinX = p.x >= Math.min(s.a.x, s.b.x) - SAME && p.x <= Math.max(s.a.x, s.b.x) + SAME;
  const withinZ = p.z >= Math.min(s.a.z, s.b.z) - SAME && p.z <= Math.max(s.a.z, s.b.z) + SAME;
  return withinX && withinZ && (Math.abs(p.x - s.a.x) < SAME || Math.abs(p.z - s.a.z) < SAME);
}

/** The point on the straight street `s` nearest to `p`. */
function nearestOn(p: Vec2, s: TownStreet): Vec2 {
  const clamp = (v: number, a: number, b: number): number => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));
  return { x: clamp(p.x, s.a.x, s.b.x), z: clamp(p.z, s.a.z, s.b.z) };
}

/** The node a building's driveway starts from: HQ, the lot, or the building's yard. */
function doorNode(building: string): string {
  if (building === 'hq') return HQ_NODE;
  if (building === 'parking') return LOT_NODE;
  return `yard:${building}`;
}

/**
 * The roads as a graph over the street network: crossings, the end of each driveway on its
 * street, and per building a yard at its door (HQ's door is `hq`). Street segments join
 * consecutive points on a street; HQ's only road is its driveway onto the south street, and
 * Gate B's footpath leads to the lot.
 */
export function roadGraph(
  plan: Partial<Pick<TownPlan, 'roads' | 'streets' | 'crossings' | 'driveways' | 'checkYard' | 'gates' | 'lot'>>,
): RoadGraph {
  const nodes = new Map<string, Vec2>();
  const edges = new Set<string>();
  const link = (a: string, b: string): void => {
    if (a === b) return;
    edges.add(edgeKey(a, b));
    edges.add(edgeKey(b, a));
  };
  const streets = plan.streets ?? [];
  const crossings = plan.crossings ?? [];
  // The taxiway and the airport road end at the apron; the grid and the cargo road carry the rest.
  const grid = streets.filter((s) => s.id !== 'airport' && s.id !== 'taxiway');
  const onStreets = new Map<string, Map<string, Vec2>>(grid.map((s) => [s.id, new Map()]));
  const addToStreets = (id: string, at: Vec2): void => {
    for (const s of grid) if (onStreet(at, s)) onStreets.get(s.id)!.set(id, at);
  };
  for (const c of crossings) {
    nodes.set(c.id, c.at);
    addToStreets(c.id, c.at);
  }
  const ends = new Map<string, Vec2>(crossings.map((c) => [c.id, c.at]));
  const endAt = (name: string, at: Vec2): string => {
    for (const [id, p] of ends) if (Math.abs(p.x - at.x) < SAME && Math.abs(p.z - at.z) < SAME) return id;
    ends.set(name, at);
    nodes.set(name, at);
    addToStreets(name, at);
    return name;
  };
  for (const d of plan.driveways ?? []) {
    const door = doorNode(d.building);
    nodes.set(door, d.door);
    link(door, endAt(`end:${d.building}`, d.end));
  }
  // The check bays have no driveway in the plan; they join the nearest street.
  if (plan.checkYard && grid.length > 0) {
    const at = plan.checkYard.centre;
    const street = [...grid].sort((s, t) => distance(at, nearestOn(at, s)) - distance(at, nearestOn(at, t)))[0]!;
    nodes.set(BAYS, at);
    link(BAYS, endAt('end:bays', nearestOn(at, street)));
  }
  for (const s of grid) {
    const horizontal = Math.abs(s.a.z - s.b.z) < SAME;
    const points = [...onStreets.get(s.id)!].sort(([, p], [, q]) => (horizontal ? p.x - q.x : p.z - q.z));
    for (let i = 0; i + 1 < points.length; i++) link(points[i]![0], points[i + 1]![0]);
  }
  // The cargo road runs on south of the north street to the apron's edge, then across the apron to its yard.
  const cargo = streets.find((s) => s.id === 'cargo');
  const cargoCrossing = crossings.find((c) => c.streets.includes('cargo'));
  if (cargo && cargoCrossing && nodes.has('yard:apron')) {
    nodes.set('end:cargo', cargo.b);
    link(cargoCrossing.id, 'end:cargo');
    link('end:cargo', 'yard:apron');
  }
  // The taxiway leaves the apron for the runway.
  for (const d of plan.driveways ?? []) if (d.street === 'taxiway' && nodes.has('yard:apron')) link(`end:${d.building}`, 'yard:apron');
  // Gate A and Gate B are doors on HQ's walls; a footpath leads from Gate B to the lot.
  if (plan.gates) {
    nodes.set(GATE_A_NODE, plan.gates.a.centre);
    nodes.set(GATE_B_NODE, plan.gates.b.centre);
    link(HQ_NODE, GATE_A_NODE);
    link(HQ_NODE, GATE_B_NODE);
    if (plan.lot) {
      if (!nodes.has(LOT_NODE)) nodes.set(LOT_NODE, plan.lot.footprint.centre);
      link(GATE_B_NODE, LOT_NODE);
    }
  }
  return { nodes, edges };
}

const BAYS = 'yard:bays';

function distance(p: Vec2, q: Vec2): number {
  return Math.hypot(p.x - q.x, p.z - q.z);
}

/** The nodes walked from `a` to `b` along road edges (the shortest by distance), or null if there is no way. */
export function pathBetween(graph: RoadGraph, a: string, b: string): string[] | null {
  if (!graph.nodes.has(a) || !graph.nodes.has(b)) return null;
  const best = new Map<string, number>([[a, 0]]);
  const previous = new Map<string, string>();
  const done = new Set<string>();
  for (;;) {
    let node: string | null = null;
    for (const [n, d] of best) if (!done.has(n) && (node === null || d < best.get(node)!)) node = n;
    if (node === null) return null;
    if (node === b) break;
    done.add(node);
    const from = graph.nodes.get(node)!;
    for (const [next, at] of graph.nodes) {
      if (done.has(next) || !hasEdge(graph, node, next)) continue;
      const d = best.get(node)! + distance(from, at);
      if (d < (best.get(next) ?? Infinity)) {
        best.set(next, d);
        previous.set(next, node);
      }
    }
  }
  const path = [b];
  while (path[0] !== a) path.unshift(previous.get(path[0]!)!);
  return path;
}

/** The street, driveway and footpath polyline from node `a` to node `b`, or null if there is no way. */
export function routePoints(graph: RoadGraph, a: string, b: string): Vec2[] | null {
  const path = pathBetween(graph, a, b);
  return path ? path.map((n) => ({ ...graph.nodes.get(n)! })) : null;
}

export type CommuterTarget = 'factory' | 'hq';

/** A worker the town should show, derived from the snapshot and the board. */
export interface CommuterWant {
  key: string;
  agentId: string;
  issue: number;
  factoryId: string;
  /** The factory's layout slot. */
  slot: number;
  target: CommuterTarget;
  /** Road nodes from where the worker sets off to its target. */
  path: string[];
}

/** The board column a ticket sits in, or null if the board does not list it. */
function columnOf(board: BoardData | null, issue: number): string | null {
  for (const column of board?.columns ?? []) {
    if (column.items.some((card) => card.number === issue)) return column.id;
  }
  return null;
}

/** HQ's gate while a drain runs: no new worker leaves; those in `running` (`factory:agent`) finish. */
export interface DrainGate {
  closed: boolean;
  running: ReadonlySet<string>;
}

/**
 * One worker per build session: a worker agent on a ticket, in a placed factory.
 * It heads for its factory while the ticket is in progress (or not on the board yet)
 * and back to HQ once the ticket has left the build stage. Rescues and the crew are
 * visitors with their own routes, so they are left out.
 */
export function commuterWants(
  factories: readonly Pick<Factory, 'id' | 'zones'>[],
  board: BoardData | null,
  placements: readonly FactoryPlacement[],
  graph: RoadGraph,
  gate?: DrainGate,
): CommuterWant[] {
  const slots = new Map(placements.map((p) => [p.factoryId, p.slot]));
  const wants: CommuterWant[] = [];
  for (const factory of factories) {
    const slot = slots.get(factory.id);
    if (slot === undefined) continue;
    for (const zone of factory.zones) {
      for (const agent of zone.agents) {
        if (agent.role !== 'worker' || agent.currentIssue === null) continue;
        const column = columnOf(board, agent.currentIssue);
        const target: CommuterTarget = column === null || column === 'in-progress' ? 'factory' : 'hq';
        const yard = `yard:${factory.id}`;
        const path = target === 'factory' ? pathBetween(graph, HQ_NODE, yard) : pathBetween(graph, yard, HQ_NODE);
        if (!path) continue;
        const key = `${factory.id}:${agent.id}`;
        // The gate is shut: a worker for a ticket claimed after the drain began stays inside.
        if (gate?.closed && target === 'factory' && !gate.running.has(key)) continue;
        wants.push({
          key,
          agentId: agent.id,
          issue: agent.currentIssue,
          factoryId: factory.id,
          slot,
          target,
          path,
        });
      }
    }
  }
  return wants;
}

export interface CommuterState {
  key: string;
  factoryId: string;
  target: CommuterTarget;
  walking: boolean;
  x: number;
  z: number;
  heading: number;
}

interface Commuter {
  want: CommuterWant;
  /** HQ to the factory's yard; a worker heading home walks it backwards. */
  route: Route;
  timeline: VisitTimeline;
}

/**
 * The workers in town: a timeline per session along its spoke. `sync` starts workers
 * at HQ, turns them round when their target changes and drops those whose session is
 * gone at once; `step` walks them by elapsed time; `states` says where each stands.
 */
export class CommuterTracker {
  private commuters = new Map<string, Commuter>();

  /** The roads to walk; replace it when the layout changes, then `sync`. */
  constructor(public graph: RoadGraph) {}

  sync(wants: readonly CommuterWant[]): void {
    const keys = new Set(wants.map((w) => w.key));
    for (const key of [...this.commuters.keys()]) if (!keys.has(key)) this.commuters.delete(key);
    for (const want of wants) {
      const out = pathBetween(this.graph, HQ_NODE, `yard:${want.factoryId}`);
      if (!out) continue;
      const route = makeRoute(out.map((n) => this.graph.nodes.get(n)!));
      const existing = this.commuters.get(want.key);
      if (existing) {
        existing.want = want;
        existing.route = route;
        existing.timeline.setLength(route.length);
        continue;
      }
      this.commuters.set(want.key, {
        want,
        route,
        timeline: new VisitTimeline({ length: route.length, speed: () => COMMUTER_SPEED }),
      });
    }
  }

  step(dtMs: number): void {
    for (const c of this.commuters.values()) c.timeline.step(dtMs, c.want.target === 'factory');
  }

  states(): CommuterState[] {
    return [...this.commuters.values()].map((c) => {
      const at = pointAt(c.route, c.timeline.s);
      const phase = c.timeline.phase;
      return {
        key: c.want.key,
        factoryId: c.want.factoryId,
        target: c.want.target,
        walking: phase === 'arriving' || phase === 'leaving',
        x: at.x,
        z: at.z,
        // Heading home, face back down the road.
        heading: phase === 'leaving' ? at.heading + Math.PI : at.heading,
      };
    });
  }
}
