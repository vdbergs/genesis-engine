/**
 * Car trips: a ticket that changes lanes on the board becomes a car driving the roads
 * between HQ, a factory and the warehouse. Pure state-to-animation logic: which lane
 * move is a trip, the shortest road path, a queue per ticket that runs trips one at a
 * time, and the rebuild of mid-trip cars from a board snapshot. No WebGL in here.
 */

import type { BoardColumnId, BoardData } from '../data/board-api';
import { HQ_NODE, hasEdge, type RoadGraph } from './commuters';
import { makeRoute, pointAt, VisitTimeline } from './visits';

/** Cars drive faster than workers walk. */
export const CAR_SPEED = 8;
/** A reloaded client only rebuilds cars for moves newer than this; older ones have long arrived. */
export const RECENT_MS = 60_000;

export type Building = 'hq' | 'factory' | 'warehouse';

export interface LaneTrip {
  from: Building;
  to: Building;
}

/** Lanes where a ticket waits at HQ to be built (the last two are rework sent back to build). */
const READY: readonly string[] = ['backlog', 'planning', 'plan-review', 'critic-review', 'needs-you'];

/**
 * The trip a ticket makes when it moves from lane `from` to lane `to`, or null when the
 * move is not a trip: a reorder within a lane, parking, and moves between lanes that
 * both sit at HQ (such as review to critic review, or shipped to warehouse, which the
 * plane handles).
 */
export function laneTrip(from: string, to: string): LaneTrip | null {
  if (to === 'in-progress' && READY.includes(from)) return { from: 'hq', to: 'factory' };
  if (from === 'in-progress' && to === 'review') return { from: 'factory', to: 'hq' };
  if (from === 'review' && to === 'warehouse') return { from: 'hq', to: 'warehouse' };
  return null;
}

/** Lanes whose newest trip a ticket is still on its way through: the lane a trip ends in. */
const TRIP_LANE: Partial<Record<BoardColumnId, LaneTrip>> = {
  'in-progress': { from: 'hq', to: 'factory' },
  review: { from: 'factory', to: 'hq' },
  warehouse: { from: 'hq', to: 'warehouse' },
};

export interface Trip {
  ticket: number;
  from: Building;
  to: Building;
  /** The lane the trip ends in. */
  lane: BoardColumnId;
}

/** Where every ticket on a board sits. */
function columns(board: BoardData | null): Map<number, BoardColumnId> {
  const map = new Map<number, BoardColumnId>();
  for (const column of board?.columns ?? []) for (const card of column.items) map.set(card.number, column.id);
  return map;
}

/**
 * The trips that led each ticket to its current lane, as rebuilt from a board snapshot.
 * "Active" is defined here once: a ticket's newest trip, as long as the ticket is still
 * in the lane that trip ends in. The live stream (`TripTracker.active`) agrees.
 */
export function activeTrips(board: BoardData | null): Trip[] {
  const trips: Trip[] = [];
  for (const [ticket, lane] of columns(board)) {
    const trip = TRIP_LANE[lane];
    if (trip) trips.push({ ticket, ...trip, lane });
  }
  return trips;
}

/** The shortest path from `a` to `b` along road edges (breadth first), or null if there is none. */
export function shortestPath(graph: RoadGraph, a: string, b: string): string[] | null {
  if (!graph.nodes.has(a) || !graph.nodes.has(b)) return null;
  const previous = new Map<string, string | null>([[a, null]]);
  const queue = [a];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    if (node === b) break;
    for (const next of graph.nodes.keys()) {
      if (previous.has(next) || !hasEdge(graph, node, next)) continue;
      previous.set(next, node);
      queue.push(next);
    }
  }
  if (!previous.has(b)) return null;
  const path: string[] = [];
  for (let node: string | null | undefined = b; node; node = previous.get(node)) path.unshift(node);
  return path;
}

export const WAREHOUSE_NODE = 'yard:warehouse';

export interface CarState {
  key: string;
  ticket: number;
  x: number;
  z: number;
  heading: number;
  /** Held still by a Headroom outage: a cloud-bound car waits until the proxy is back. */
  halted: boolean;
}

interface Running {
  trip: Trip;
  path: string[];
  points: ReturnType<typeof makeRoute>;
  timeline: VisitTimeline;
  seq: number;
}

/**
 * The cars in town. `diff` turns lane moves between two boards into queued trips,
 * `restore` rebuilds the recent ones after a reload, `step` drives the head trip of
 * each ticket's queue (so a ticket's cars run in order and never overlap), and
 * `states` says where each car is.
 */
export class TripTracker {
  private queues = new Map<number, Trip[]>();
  private running = new Map<number, Running>();
  /** Each known ticket's lane and the newest trip that led there. */
  private known = new Map<number, { lane: BoardColumnId; last: Trip | null }>();
  private seq = 0;
  /** A Headroom outage is open: cloud-bound trips (HQ to a factory) stand still. */
  private halted = false;

  /** `factoryFor` names the factory a ticket is built in, or null if none holds it yet; it is asked when a trip starts. */
  constructor(
    public graph: RoadGraph,
    private factoryFor: (ticket: number) => string | null = () => null,
  ) {}

  /** Queue one trip per ticket that moved between `prev` and `next`; forget tickets that left the board. */
  diff(prev: BoardData | null, next: BoardData | null): void {
    const before = columns(prev);
    const after = columns(next);
    for (const ticket of before.keys()) if (!after.has(ticket)) this.remove(ticket);
    for (const [ticket, lane] of after) {
      const was = before.get(ticket);
      if (was === undefined) {
        // First seen: no car (it did not move in front of us), but it counts like a rebuild would count it.
        const arrived = TRIP_LANE[lane];
        if (!this.known.has(ticket)) this.known.set(ticket, { lane, last: arrived ? { ticket, ...arrived, lane } : null });
        continue;
      }
      if (was === lane) continue;
      const move = laneTrip(was, lane);
      const trip: Trip | null = move ? { ticket, ...move, lane } : null;
      if (trip) this.enqueue(trip);
      this.known.set(ticket, { lane, last: trip ?? (this.known.get(ticket)?.last ?? null) });
    }
  }

  /**
   * After a reload: start cars for tickets that moved lately, as far along as the time since their move.
   * The rebuild matches the live stream in *active trips* (activeTrips); only recent ones get a visible car,
   * so older ones are deliberately counted but not drawn.
   */
  restore(board: BoardData | null, nowMs: number): void {
    this.queues.clear();
    this.running.clear();
    this.known.clear();
    const updated = new Map<number, number>();
    for (const column of board?.columns ?? []) for (const card of column.items) updated.set(card.number, card.updatedAt);
    for (const trip of activeTrips(board)) {
      this.known.set(trip.ticket, { lane: trip.lane, last: trip });
      const age = nowMs - (updated.get(trip.ticket) ?? 0);
      if (age >= RECENT_MS) continue;
      this.enqueue(trip);
      this.stepTicket(trip.ticket, Math.max(age, 0));
    }
    for (const [ticket, lane] of columns(board)) {
      if (!this.known.has(ticket)) this.known.set(ticket, { lane, last: null });
    }
  }

  /** While true, trips that feed a factory's cloud model calls neither start nor move; false lets them go on. */
  setHalted(halted: boolean): void {
    this.halted = halted;
  }

  private isHalted(trip: Trip): boolean {
    return this.halted && trip.from === 'hq' && trip.to === 'factory';
  }

  private enqueue(trip: Trip): void {
    const queue = this.queues.get(trip.ticket) ?? [];
    queue.push(trip);
    this.queues.set(trip.ticket, queue);
  }

  /** Drop every queued and running trip of a ticket (it was deleted or closed). */
  remove(ticket: number): void {
    this.queues.delete(ticket);
    this.running.delete(ticket);
    this.known.delete(ticket);
  }

  /** The newest trip of each ticket that is still in the lane it ends in. */
  active(): Trip[] {
    const trips: Trip[] = [];
    for (const { lane, last } of this.known.values()) if (last && last.lane === lane) trips.push(last);
    return trips;
  }

  /** The graph node a building is at for `ticket`, or null if there is no such building yet. */
  private nodeOf(building: Building, ticket: number): string | null {
    if (building === 'hq') return HQ_NODE;
    if (building === 'warehouse') return WAREHOUSE_NODE;
    const held = this.factoryFor(ticket);
    if (held !== null && this.graph.nodes.has(`yard:${held}`)) return `yard:${held}`;
    for (const node of this.graph.nodes.keys()) {
      if (node.startsWith('yard:') && node !== WAREHOUSE_NODE) return node;
    }
    return null;
  }

  private start(trip: Trip): Running | null {
    const a = this.nodeOf(trip.from, trip.ticket);
    const b = this.nodeOf(trip.to, trip.ticket);
    const path = a && b ? shortestPath(this.graph, a, b) : null;
    if (!path) return null;
    const route = makeRoute(path.map((n) => this.graph.nodes.get(n)!));
    return {
      trip,
      path,
      points: route,
      timeline: new VisitTimeline({ length: route.length, speed: () => CAR_SPEED }),
      seq: this.seq++,
    };
  }

  /** The road nodes each running car follows, by ticket. */
  paths(): Map<number, string[]> {
    return new Map([...this.running].map(([ticket, r]) => [ticket, r.path]));
  }

  step(dtMs: number): void {
    for (const ticket of [...this.queues.keys()]) this.stepTicket(ticket, dtMs);
  }

  private stepTicket(ticket: number, dtMs: number): void {
    const queue = this.queues.get(ticket);
    if (!queue) return;
    let run = this.running.get(ticket);
    if (!run) {
      const trip = queue[0];
      if (!trip) {
        this.queues.delete(ticket);
        return;
      }
      if (this.isHalted(trip)) return;
      const started = this.start(trip);
      if (!started) {
        // No road to drive (the town has no such building yet): skip it.
        queue.shift();
        return;
      }
      run = started;
      this.running.set(ticket, run);
    }
    if (this.isHalted(run.trip)) return;
    run.timeline.step(dtMs, true);
    if (run.timeline.phase === 'working') {
      this.running.delete(ticket);
      queue.shift();
      if (queue.length === 0) this.queues.delete(ticket);
    }
  }

  states(): CarState[] {
    return [...this.running].map(([ticket, r]) => ({
      key: `${ticket}:${r.seq}`,
      ticket,
      ...pointAt(r.points, r.timeline.s),
      halted: this.isHalted(r.trip),
    }));
  }
}
