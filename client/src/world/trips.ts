/**
 * Car trips: a ticket that changes lanes on the board becomes a car driving the roads
 * between HQ, a factory and the warehouse. Pure state-to-animation logic: which lane
 * move is a trip, the shortest road path, a queue per ticket that runs trips one at a
 * time, and the rebuild of mid-trip cars from a board snapshot. No WebGL in here.
 */

import type { BoardColumnId, BoardData } from '../data/board-api';
import type { StaffMember } from '../data/staff-api';
import { GATE_B_NODE, HQ_NODE, LOT_NODE, hasEdge, type RoadGraph } from './commuters';
import { lineStage } from './line-stage';
import type { Traffic } from './traffic';
import { makeRoute, pointAt, VisitTimeline } from './visits';

/** Cars drive faster than workers walk. */
export const CAR_SPEED = 8;
/** A reloaded client only rebuilds cars for moves newer than this; older ones have long arrived. */
export const RECENT_MS = 60_000;

export type Building = 'hq' | 'factory' | 'warehouse' | 'bays' | 'office' | 'lot' | 'lab';

export interface LaneTrip {
  from: Building;
  to: Building;
}

/** Lanes where a ticket waits at HQ to be built. */
const READY: readonly string[] = ['backlog', 'planning', 'plan-review'];
/** Lanes where a ticket waits as a car in the staff parking lot. */
const AT_LOT: readonly string[] = ['review', 'critic-review', 'needs-you', 'parked'];

/**
 * The trip a ticket makes when it moves from lane `from` to lane `to`, or null when the
 * move is not a trip: a reorder within a lane, and moves between lanes that share a
 * stop (such as review to critic review, both in the lot, or shipped, which the plane handles). Test runs come from the staff stream instead.
 */
export function laneTrip(from: string, to: string): LaneTrip | null {
  if (to === 'in-progress' && READY.includes(from)) return { from: 'hq', to: 'factory' };
  if (from === 'in-progress' && AT_LOT.includes(to)) return { from: 'factory', to: 'lot' };
  if (READY.includes(from) && AT_LOT.includes(to)) return { from: 'hq', to: 'lot' };
  // QA starts: the car drives from the lot to the QA lab.
  if (AT_LOT.includes(from) && to === 'qa') return { from: 'lot', to: 'lab' };
  // The round continues (or a rejection): the car drives back to the line.
  if (AT_LOT.includes(from) && to === 'in-progress') return { from: 'lot', to: 'factory' };
  if (from === 'qa' && to === 'in-progress') return { from: 'lab', to: 'factory' };
  if (AT_LOT.includes(from) && to === 'warehouse') return { from: 'lot', to: 'warehouse' };
  if (from === 'qa' && to === 'warehouse') return { from: 'lab', to: 'warehouse' };
  return null;
}

/** Where a ticket in `lane` stands. */
export function laneSite(lane: string): Building {
  if (lane === 'in-progress') return 'factory';
  if (AT_LOT.includes(lane)) return 'lot';
  if (lane === 'qa') return 'lab';
  if (lane === 'warehouse') return 'warehouse';
  return 'hq';
}

/** Lanes whose newest trip a ticket is still on its way through: the lane a trip ends in. */
const TRIP_LANE: Partial<Record<BoardColumnId, LaneTrip>> = {
  'in-progress': { from: 'hq', to: 'factory' },
  review: { from: 'factory', to: 'lot' },
  'critic-review': { from: 'factory', to: 'lot' },
  'needs-you': { from: 'factory', to: 'lot' },
  parked: { from: 'factory', to: 'lot' },
  qa: { from: 'lot', to: 'lab' },
  warehouse: { from: 'lot', to: 'warehouse' },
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
export const BAYS_NODE = 'yard:bays';
export const LAB_NODE = 'yard:qa-lab';
/** Yards that belong to no factory. */
const SHARED_YARDS = [WAREHOUSE_NODE, BAYS_NODE, LAB_NODE, LOT_NODE];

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
  /** Where each ticket stands now, once its car has arrived (or would have). */
  private sites = new Map<number, Building>();
  /** Tickets whose car is at the test bays: a test run is on. */
  private testing = new Set<number>();
  private board: BoardData | null = null;
  /** Trips that finished since the last `takeArrived`. */
  private arrived: Trip[] = [];
  /** A Headroom outage is open: cloud-bound trips (HQ to a factory) stand still. */
  private halted = false;
  /** The stop signs cars obey; without it they drive freely. */
  traffic: Traffic | null = null;

  /** `factoryFor` names the factory a ticket is built in, or null if none holds it yet; it is asked when a trip starts. */
  constructor(
    public graph: RoadGraph,
    private factoryFor: (ticket: number) => string | null = () => null,
  ) {}

  /** Queue one trip per ticket that moved between `prev` and `next`; forget tickets that left the board. */
  diff(prev: BoardData | null, next: BoardData | null): void {
    this.board = next;
    const before = columns(prev);
    const after = columns(next);
    for (const ticket of before.keys()) if (!after.has(ticket)) this.remove(ticket);
    for (const [ticket, lane] of after) {
      const was = before.get(ticket);
      if (was === undefined) {
        // First seen: no car (it did not move in front of us), but it counts like a rebuild would count it.
        const arrived = TRIP_LANE[lane];
        if (!this.known.has(ticket)) {
          this.known.set(ticket, { lane, last: arrived ? { ticket, ...arrived, lane } : null });
          this.sites.set(ticket, laneSite(lane));
        }
        continue;
      }
      if (was === lane) continue;
      const move = laneTrip(was, lane);
      // A car still at the test bays leaves from there.
      const from = move && this.testing.has(ticket) && move.from === 'factory' ? 'bays' : move?.from;
      const trip: Trip | null = move ? { ticket, from: from!, to: move.to, lane } : null;
      if (trip) this.enqueue(trip);
      this.testing.delete(ticket);
      this.sites.set(ticket, laneSite(lane));
      // The newest trip is kept as the lane's own (a rejection and a first build both end at the line,
      // and a move between lot lanes stays the car that parked).
      const own = TRIP_LANE[lane];
      this.known.set(ticket, { lane, last: own ? { ticket, ...own, lane } : (trip ?? this.known.get(ticket)?.last ?? null) });
    }
  }

  /**
   * The staff sessions at work: a ticket whose checks start drives from its line to the test bays,
   * and back when they end (if it is still being built; otherwise the lane move carries it on).
   * Needs the board seen by `diff` or `restore`.
   */
  setStaff(staff: readonly StaffMember[]): void {
    for (const [ticket, { lane }] of this.known) {
      if (lane !== 'in-progress') continue;
      const running = lineStage(ticket, this.board, staff) === 'Tests';
      const was = this.testing.has(ticket);
      if (running === was) continue;
      if (running) this.testing.add(ticket);
      else this.testing.delete(ticket);
      this.sites.set(ticket, running ? 'bays' : 'factory');
      this.enqueue(running ? { ticket, from: 'factory', to: 'bays', lane } : { ticket, from: 'bays', to: 'factory', lane });
    }
  }

  /** Stops of the tickets whose cars have arrived (no trip queued or running). */
  arrivedSites(): Building[] {
    return [...this.sites].filter(([ticket]) => !this.queues.has(ticket)).map(([, site]) => site);
  }

  /** Where `ticket` stands now: the stop of its stage, or null if the tracker does not know it. */
  siteOf(ticket: number): Building | null {
    return this.sites.get(ticket) ?? null;
  }

  /**
   * After a reload: start cars for tickets that moved lately, as far along as the time since their move.
   * The rebuild matches the live stream in *active trips* (activeTrips); only recent ones get a visible car,
   * so older ones are deliberately counted but not drawn.
   */
  restore(board: BoardData | null, nowMs: number, staff: readonly StaffMember[] = []): void {
    for (const ticket of this.running.keys()) this.traffic?.release(`car:${ticket}`);
    this.queues.clear();
    this.running.clear();
    this.known.clear();
    this.sites.clear();
    this.testing.clear();
    this.board = board;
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
      // Every ticket stands at the stop of its stage; trips that ended long ago leave no car on a road.
      const testing = lane === 'in-progress' && lineStage(ticket, board, staff) === 'Tests';
      if (testing) this.testing.add(ticket);
      this.sites.set(ticket, testing ? 'bays' : laneSite(lane));
    }
    // Cars that arrived while catching up are not news.
    this.arrived = [];
  }

  /** The trips that finished since the last call, oldest first. */
  takeArrived(): Trip[] {
    return this.arrived.splice(0);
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
    this.traffic?.release(`car:${ticket}`);
    this.queues.delete(ticket);
    this.running.delete(ticket);
    this.known.delete(ticket);
    this.sites.delete(ticket);
    this.testing.delete(ticket);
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
    if (building === 'bays') return BAYS_NODE;
    if (building === 'office') return GATE_B_NODE;
    if (building === 'lot') return LOT_NODE;
    if (building === 'lab') return LAB_NODE;
    const held = this.factoryFor(ticket);
    if (held !== null && this.graph.nodes.has(`yard:${held}`)) return `yard:${held}`;
    for (const node of this.graph.nodes.keys()) {
      if (node.startsWith('yard:') && !SHARED_YARDS.includes(node)) return node;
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
    if (this.isHalted(run.trip)) {
      this.traffic?.release(`car:${ticket}`);
      return;
    }
    const before = run.timeline.s;
    run.timeline.step(dtMs, true);
    if (this.traffic) {
      const free = run.timeline.s - before;
      const allowed = this.traffic.advance(`car:${ticket}`, run.points, before, free, dtMs);
      if (allowed < free) {
        run.timeline.s = before + allowed;
        run.timeline.phase = 'arriving';
      }
    }
    if (run.timeline.phase === 'working') {
      this.traffic?.release(`car:${ticket}`);
      this.running.delete(ticket);
      this.arrived.push(run.trip);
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
