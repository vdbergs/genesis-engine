/**
 * The flow at HQ's gates, pure state: backlog tickets as a queue at Gate A (capped, a sign
 * counts the rest), staff walking in at Gate A when a ticket is picked and in and out at
 * Gate B, and a car in the staff lot per ticket that waits in review, critic review, needs-you
 * or parked. The cars between the line and the lot are the `TripTracker`'s. No three.js in here.
 */

import type { BoardColumnId, BoardData } from '../data/board-api';
import { GATE_A_NODE, GATE_B_NODE, HQ_NODE, COMMUTER_SPEED, type RoadGraph } from './commuters';
import { laneSite, type Trip } from './trips';
import type { Vec2 } from './town';
import { PARKING_SPACES } from './town';
import { makeRoute, pointAt, VisitTimeline, type Route } from './visits';

/** Figures drawn in the Gate A queue; further backlog tickets are counted on the sign. */
export const QUEUE_CAP = 8;
/** Metres between figures in the queue. */
export const QUEUE_PITCH = 1.1;

export interface QueueView {
  /** Backlog tickets drawn as figures, front of the queue (next to be picked) first. */
  tickets: readonly number[];
  /** Backlog tickets beyond the cap. */
  overflow: number;
}

/** The backlog as a queue: cards in the order the column lists them, which is the pick order. */
export function queueView(board: BoardData | null): QueueView {
  const backlog = board?.columns.find((c) => c.id === 'backlog')?.items ?? [];
  return {
    tickets: backlog.slice(0, QUEUE_CAP).map((c) => c.number),
    overflow: Math.max(0, backlog.length - QUEUE_CAP),
  };
}

/** Where the queue figures stand: a line from Gate A running away from HQ. */
export function queueSlots(graph: RoadGraph, count: number): Vec2[] {
  const gate = graph.nodes.get(GATE_A_NODE);
  if (!gate) return [];
  const hq = graph.nodes.get(HQ_NODE) ?? { x: 0, z: 0 };
  const dist = Math.hypot(gate.x - hq.x, gate.z - hq.z) || 1;
  const ux = (gate.x - hq.x) / dist;
  const uz = (gate.z - hq.z) / dist;
  return Array.from({ length: count }, (_, i) => ({
    x: gate.x + ux * QUEUE_PITCH * (i + 1),
    z: gate.z + uz * QUEUE_PITCH * (i + 1),
  }));
}

/** Lanes where a ticket's car waits in the lot. */
export function isLotLane(lane: BoardColumnId | string): boolean {
  return laneSite(lane) === 'lot';
}

export interface LotCar {
  ticket: number;
  x: number;
  z: number;
}

export interface LotView {
  /** One car per ticket waiting in the lot, up to the number of spaces. */
  cars: readonly LotCar[];
  /** Tickets beyond the spaces. */
  overflow: number;
}

export interface WalkerState {
  key: string;
  x: number;
  z: number;
  heading: number;
  walking: boolean;
}

interface Walker {
  key: string;
  route: Route;
  timeline: VisitTimeline;
}

/**
 * The people and parked cars at HQ. `diff` turns lane moves into walkers (a picked ticket's
 * figure in through Gate A, the figure out through Gate B that hands the work out), `arrive`
 * sends a figure in through Gate B when a car has parked, `restore` rebuilds the queue and the
 * lot from the board alone, and `step` walks everyone.
 */
export class HqFlow {
  private board: BoardData | null = null;
  private walkers = new Map<string, Walker>();
  /** The space each waiting ticket holds, kept while it waits so cars do not shuffle. */
  private spaces = new Map<number, number>();
  private waiting: number[] = [];
  private seq = 0;

  /** `lotSpaces` is the centre of each space in the lot (`TownPlan.lot.spaces`). */
  constructor(
    public graph: RoadGraph,
    private lotSpaces: readonly Vec2[] = [],
  ) {}

  /** The lot was (re)planned: park the waiting cars in its spaces. */
  setLotSpaces(spaces: readonly Vec2[]): void {
    this.lotSpaces = spaces;
    this.spaces.clear();
    this.assignSpaces();
  }

  queue(): QueueView {
    return queueView(this.board);
  }

  /** The cars parked in the lot; a ticket whose car is still driving (`driving`) has none yet. */
  lot(driving: ReadonlySet<number> = new Set()): LotView {
    const cars: LotCar[] = [];
    for (const [ticket, space] of this.spaces) {
      const at = this.lotSpaces[space];
      if (at && !driving.has(ticket)) cars.push({ ticket, x: at.x, z: at.z });
    }
    return { cars, overflow: Math.max(0, this.waiting.length - this.spaces.size) };
  }

  /** Queue the walkers for each ticket that moved between `prev` and `next`. */
  diff(prev: BoardData | null, next: BoardData | null): void {
    this.board = next;
    const before = lanes(prev);
    for (const [ticket, lane] of lanes(next)) {
      const was = before.get(ticket);
      if (was === undefined || was === lane) continue;
      if (was === 'backlog' && (lane === 'planning' || lane === 'in-progress')) this.walk(`in:${ticket}`, GATE_A_NODE, HQ_NODE);
      // The work is handed out through Gate B; its car drives to the line.
      if (lane === 'in-progress' && laneSite(was) === 'hq') this.walk(`out:${ticket}`, HQ_NODE, GATE_B_NODE);
    }
    this.assignSpaces();
  }

  /** A car parked in the lot: its figure walks in through Gate B. */
  arrive(trips: readonly Trip[]): void {
    for (const trip of trips) if (trip.to === 'lot') this.walk(`park:${trip.ticket}`, GATE_B_NODE, HQ_NODE);
  }

  /** After a restart: the queue and the lot come from the board; nobody is mid-walk. */
  restore(board: BoardData | null): void {
    this.board = board;
    this.walkers.clear();
    this.spaces.clear();
    this.assignSpaces();
  }

  step(dtMs: number): void {
    for (const [key, w] of [...this.walkers]) {
      w.timeline.step(dtMs, true);
      if (w.timeline.phase === 'working') this.walkers.delete(key);
    }
  }

  walkerStates(): WalkerState[] {
    return [...this.walkers.values()].map((w) => {
      const at = pointAt(w.route, w.timeline.s);
      return { key: w.key, x: at.x, z: at.z, heading: at.heading, walking: true };
    });
  }

  private walk(key: string, from: string, to: string): void {
    const a = this.graph.nodes.get(from);
    const b = this.graph.nodes.get(to);
    if (!a || !b) return;
    const route = makeRoute([a, b]);
    const unique = `${key}#${this.seq++}`;
    this.walkers.set(unique, {
      key: unique,
      route,
      timeline: new VisitTimeline({ length: route.length, speed: () => COMMUTER_SPEED }),
    });
  }

  /** Give each waiting ticket a space (the lowest free one), and free those that left. */
  private assignSpaces(): void {
    const waiting: number[] = [];
    for (const [ticket, lane] of lanes(this.board)) if (isLotLane(lane)) waiting.push(ticket);
    this.waiting = waiting.sort((p, q) => p - q);
    const now = new Set(waiting);
    for (const ticket of [...this.spaces.keys()]) if (!now.has(ticket)) this.spaces.delete(ticket);
    const taken = new Set(this.spaces.values());
    const limit = Math.min(PARKING_SPACES, this.lotSpaces.length);
    for (const ticket of this.waiting) {
      if (this.spaces.has(ticket)) continue;
      let space = 0;
      while (taken.has(space)) space++;
      if (space >= limit) break;
      this.spaces.set(ticket, space);
      taken.add(space);
    }
  }
}

function lanes(board: BoardData | null): Map<number, BoardColumnId> {
  const map = new Map<number, BoardColumnId>();
  for (const column of board?.columns ?? []) for (const card of column.items) map.set(card.number, column.id);
  return map;
}
