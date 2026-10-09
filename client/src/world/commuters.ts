/**
 * Commuters: one worker per active build session, walking the roads between HQ and
 * the factory of the ticket it works on. Pure state-to-animation logic: the road
 * graph, which workers there should be and where each is headed, and a tracker that
 * walks them. No WebGL in here.
 */

import type { Factory } from '@world/types';
import type { BoardData } from '../data/board-api';
import type { FactoryPlacement } from './layout';
import type { Footprint, TownPlan, Vec2 } from './town';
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

/**
 * The roads as a graph: HQ in the middle, and per factory a gate where its road meets
 * HQ and a yard where it meets the factory's front. Every road is a spoke from HQ.
 */
export function roadGraph(
  plan: Pick<TownPlan, 'roads'> & Partial<Pick<TownPlan, 'airfield' | 'checkYard' | 'gates' | 'lot' | 'plots'>>,
): RoadGraph {
  const nodes = new Map<string, Vec2>([[HQ_NODE, { x: 0, z: 0 }]]);
  const edges = new Set<string>();
  const link = (a: string, b: string): void => {
    edges.add(edgeKey(a, b));
    edges.add(edgeKey(b, a));
  };
  for (const road of plan.roads) {
    const gate = `gate:${road.factoryId}`;
    const yard = `yard:${road.factoryId}`;
    nodes.set(gate, road.to);
    nodes.set(yard, road.from);
    link(HQ_NODE, gate);
    link(gate, yard);
  }
  // The warehouse has a straight road to HQ too (drawn by the town decor): a yard at its front, a gate halfway.
  const warehouse = plan.airfield?.warehouse;
  if (warehouse) {
    const { x, z } = warehouse.centre;
    const dist = Math.hypot(x, z) || 1;
    const front = { x: x - (x / dist) * warehouse.halfDepth, z: z - (z / dist) * warehouse.halfDepth };
    nodes.set('gate:warehouse', { x: front.x / 2, z: front.z / 2 });
    nodes.set('yard:warehouse', front);
    link(HQ_NODE, 'gate:warehouse');
    link('gate:warehouse', 'yard:warehouse');
  }
  // The check bays, the review office and the archive get the same kind of spoke: a yard at their front, a gate halfway.
  // The auditor's and performance review offices and the recycling yard are plots; they get a spoke too.
  const plot = (id: string): Footprint | undefined => plan.plots?.find((p) => p.id === id)?.footprint;
  for (const [name, footprint] of [
    ['bays', plan.checkYard],
    ['qa-lab', plot('qa-lab')],
    ['archive', plot('archive')],
    ['art-room', plot('art-room')],
    ['auditors-office', plot('auditors-office')],
    ['performance-review-office', plot('performance-review-office')],
    ['recycling-yard', plot('recycling-yard')],
    ['canteen', plot('canteen')],
  ] as const) {
    if (!footprint) continue;
    const { x, z } = footprint.centre;
    const dist = Math.hypot(x, z) || 1;
    const front = { x: x - (x / dist) * footprint.halfDepth, z: z - (z / dist) * footprint.halfDepth };
    nodes.set(`gate:${name}`, { x: front.x / 2, z: front.z / 2 });
    nodes.set(`yard:${name}`, front);
    link(HQ_NODE, `gate:${name}`);
    link(`gate:${name}`, `yard:${name}`);
  }
  // Gate A and Gate B are HQ's entrances; the lot's road leads to Gate B.
  if (plan.gates) {
    nodes.set(GATE_A_NODE, plan.gates.a.centre);
    nodes.set(GATE_B_NODE, plan.gates.b.centre);
    link(HQ_NODE, GATE_A_NODE);
    link(HQ_NODE, GATE_B_NODE);
    if (plan.lot) {
      nodes.set(LOT_NODE, plan.lot.footprint.centre);
      link(GATE_B_NODE, LOT_NODE);
    }
  }
  return { nodes, edges };
}

/** The nodes from `node` back to HQ, following the spoke it is on. */
function towardsHq(graph: RoadGraph, node: string): string[] | null {
  if (!graph.nodes.has(node)) return null;
  if (node === HQ_NODE) return [HQ_NODE];
  const id = node.slice(node.indexOf(':') + 1);
  const gate = `gate:${id}`;
  return node === gate ? [gate, HQ_NODE] : [node, gate, HQ_NODE];
}

/** The nodes walked from `a` to `b` along road edges, or null if either is not on the map. */
export function pathBetween(graph: RoadGraph, a: string, b: string): string[] | null {
  const up = towardsHq(graph, a);
  const down = towardsHq(graph, b);
  if (!up || !down) return null;
  const path = [...up, ...down.reverse().slice(1)];
  // Two spokes share HQ; on one spoke, drop the detour to HQ and back.
  for (let i = 1; i < path.length - 1; i++) {
    if (path[i - 1] === path[i + 1]) {
      path.splice(i, 2);
      i = Math.max(i - 2, 0);
    }
  }
  return path;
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
