/**
 * The archive truck: when a sweep archives tickets, a truck leaves HQ, drives to the archive
 * building, drops one box per ticket and drives back. Pure state-to-animation logic (no WebGL):
 * the sweeps seen on the board become queued deliveries, run one at a time, and the count the
 * sign shows comes from the board's total so a restart shows the same number.
 */

import type { BoardData } from '../data/board-api';
import { HQ_NODE, type RoadGraph } from './commuters';
import { CAR_SPEED, RECENT_MS, shortestPath } from './trips';
import { makeRoute, pointAt, VisitTimeline } from './visits';

/** The yard at the archive's front on the road graph. */
export const ARCHIVE_NODE = 'yard:archive';
/** Boxes drawn in the archive; the sign carries the rest. */
export const BOX_CAP = 12;

export interface Delivery {
  at: number;
  tickets: number[];
}

export interface TruckState {
  x: number;
  z: number;
  heading: number;
  /** Boxes on the back: the delivery on its way out, none on the way home. */
  loaded: number;
}

/** Boxes to draw for `count` archived tickets, and how many are left for the sign. */
export function boxCount(count: number): { boxes: number; overflow: number } {
  const n = Math.max(0, Math.floor(count));
  return { boxes: Math.min(n, BOX_CAP), overflow: Math.max(0, n - BOX_CAP) };
}

/** The text on the archive's count sign. */
export function archiveSignText(total: number): string {
  return `Archive ${Math.max(0, Math.floor(total))}`;
}

interface Leg {
  points: ReturnType<typeof makeRoute>;
  timeline: VisitTimeline;
}

export class ArchiveTruck {
  private queue: Delivery[] = [];
  private current: { delivery: Delivery; legs: Leg[]; leg: number } | null = null;
  /** The newest sweep seen, so a sweep never drives twice. */
  private lastAt = 0;
  /** The total the board reported last. */
  private total = 0;
  /** The count the sign shows: the total less the boxes still on the truck or waiting. */
  private shown = 0;

  constructor(public graph: RoadGraph) {}

  /** Queue one delivery per new sweep that archived tickets. */
  diff(_prev: BoardData | null, next: BoardData | null): void {
    for (const sweep of next?.archiveSweeps ?? []) {
      if (sweep.at <= this.lastAt) continue;
      this.lastAt = sweep.at;
      if (sweep.tickets.length > 0) this.queue.push({ at: sweep.at, tickets: [...sweep.tickets] });
    }
    this.total = next?.archived ?? this.total;
    this.settle();
  }

  /**
   * After a reload: the sign shows the board's total, boxes are those archived, and only a
   * sweep newer than RECENT_MS gets a truck (as far along as the time since the sweep).
   */
  restore(board: BoardData | null, nowMs: number): void {
    this.queue = [];
    this.current = null;
    this.total = board?.archived ?? 0;
    this.lastAt = 0;
    const recent: Delivery[] = [];
    for (const sweep of board?.archiveSweeps ?? []) {
      this.lastAt = Math.max(this.lastAt, sweep.at);
      if (sweep.tickets.length > 0 && nowMs - sweep.at < RECENT_MS) recent.push({ at: sweep.at, tickets: [...sweep.tickets] });
    }
    this.queue = recent;
    this.settle();
    const newest = recent[recent.length - 1];
    if (newest) this.step(Math.max(nowMs - newest.at, 0));
  }

  /** The count the sign shows now. */
  count(): number {
    return this.shown;
  }

  /** Boxes standing at the archive. */
  boxes(): { boxes: number; overflow: number } {
    return boxCount(this.shown);
  }

  /** The truck on the road, or null when it is parked at HQ. */
  state(): TruckState | null {
    const run = this.current;
    if (!run) return null;
    const leg = run.legs[run.leg]!;
    return { ...pointAt(leg.points, leg.timeline.s), loaded: run.leg === 0 ? run.delivery.tickets.length : 0 };
  }

  step(dtMs: number): void {
    let dt = dtMs;
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        const delivery = this.queue[0];
        if (!delivery) return;
        this.current = this.start(delivery);
      }
      const run = this.current;
      if (!run) return;
      const leg = run.legs[run.leg]!;
      leg.timeline.step(dt, true);
      dt = 0;
      if (leg.timeline.phase !== 'working') return;
      if (run.leg === 0) {
        run.leg = 1;
        this.settleDrop();
        continue;
      }
      this.current = null;
    }
  }

  /** Show the board's total once nothing is on its way; otherwise the boxes still to arrive are held back. */
  private settle(): void {
    const pending = this.queue.reduce((n, d) => n + d.tickets.length, 0);
    this.shown = Math.max(0, this.total - pending);
  }

  /** The truck is at the archive: its boxes are down. */
  private settleDrop(): void {
    this.queue.shift();
    this.settle();
  }

  private start(delivery: Delivery): { delivery: Delivery; legs: Leg[]; leg: number } | null {
    const path = shortestPath(this.graph, HQ_NODE, ARCHIVE_NODE);
    if (!path) {
      // No archive on the map yet: the boxes appear without a drive.
      this.queue.shift();
      this.settle();
      return null;
    }
    const nodes = path.map((n) => ({ ...this.graph.nodes.get(n)! }));
    const leg = (points: typeof nodes): Leg => {
      const route = makeRoute(points);
      return { points: route, timeline: new VisitTimeline({ length: route.length, speed: () => CAR_SPEED }) };
    };
    return { delivery, legs: [leg(nodes), leg([...nodes].reverse())], leg: 0 };
  }
}
