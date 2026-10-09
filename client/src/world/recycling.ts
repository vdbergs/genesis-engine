/**
 * The recycling yard bin as pure state: every rejected proposal sends a figure with a box from
 * HQ to the yard; the fifth sends the dumpster truck, which empties the bin and leaves, and the
 * count starts again. No three.js in here.
 */
import { RECYCLING_BIN_CAPACITY } from '@world/types';
import { HQ_NODE, pathBetween, type RoadGraph } from './commuters';
import { makeRoute, pointAt, VisitTimeline, type Route } from './visits';

export { RECYCLING_BIN_CAPACITY };

/** The road node of the recycling yard plot. */
export const RECYCLING_NODE = 'yard:recycling-yard';
/** The figure walks like a commuter; the truck drives like a car. */
export const FIGURE_SPEED = 3;
export const TRUCK_SPEED = 8;
/** How long the truck stays at the bin to empty it. */
export const EMPTY_MS = 1500;
/** Proposals remembered, so a repeated event for one cannot count twice. */
const REMEMBERED = 1000;

/** A proposal_rejected event, as the server sends it. */
export interface RejectionChange {
  proposalId: string;
  timestamp: number;
}

export type RecyclingActorKind = 'figure' | 'truck';

/** A trip queued by a rejection: from HQ to the yard, by road. */
export interface RecyclingTrip {
  kind: RecyclingActorKind;
  path: string[];
}

export interface RecyclingActorState {
  id: number;
  kind: RecyclingActorKind;
  x: number;
  z: number;
  heading: number;
  /** A figure carries its box on the way to the bin only. */
  carrying: boolean;
}

interface Actor {
  id: number;
  kind: RecyclingActorKind;
  route: Route;
  timeline: VisitTimeline;
  /** Ms the truck still waits at the bin; null before it arrives. */
  dwell: number | null;
  done: boolean;
}

export class RecyclingBin {
  graph: RoadGraph = { nodes: new Map(), edges: new Set() };
  /** Rejections counted towards the bin, and how many the truck has taken away in 5s. */
  private total = 0;
  private emptied = 0;
  private nextId = 1;
  private actors: Actor[] = [];
  private readonly seen = new Set<string>();

  /** Put back what the server says the bin holds after a restart. */
  restore(count: number): void {
    this.total = Math.max(0, Math.floor(count)) % RECYCLING_BIN_CAPACITY;
    this.emptied = 0;
  }

  /** What the bin holds now. */
  get count(): number {
    return this.total - this.emptied * RECYCLING_BIN_CAPACITY;
  }

  /**
   * Count a rejection once. A live one also queues the figure's trip, and the truck's when it is
   * the fifth; history only counts. Returns the trips queued.
   */
  apply(change: RejectionChange, live = true): RecyclingTrip[] {
    if (this.seen.has(change.proposalId)) return [];
    this.seen.add(change.proposalId);
    if (this.seen.size > REMEMBERED) this.seen.delete(this.seen.values().next().value as string);
    this.total++;
    const full = this.total % RECYCLING_BIN_CAPACITY === 0;
    if (!live) {
      // History cannot send a truck: the bin it filled was emptied long ago.
      if (full) this.emptied++;
      return [];
    }
    const trips: RecyclingTrip[] = [];
    const path = pathBetween(this.graph, HQ_NODE, RECYCLING_NODE);
    // A missing road skips the trip; the count stands.
    if (path) {
      trips.push({ kind: 'figure', path });
      if (full) trips.push({ kind: 'truck', path });
    }
    for (const trip of trips) this.start(trip);
    if (!path && full) this.emptied++;
    return trips;
  }

  private start(trip: RecyclingTrip): void {
    const route = makeRoute(trip.path.map((n) => this.graph.nodes.get(n)!));
    const speed = trip.kind === 'truck' ? TRUCK_SPEED : FIGURE_SPEED;
    this.actors.push({
      id: this.nextId++,
      kind: trip.kind,
      route,
      timeline: new VisitTimeline({ length: route.length, speed: () => speed }),
      dwell: null,
      done: false,
    });
  }

  step(dtMs: number): void {
    for (const a of this.actors) {
      // A figure drops its box and walks back; the truck empties the bin, waits, then leaves.
      let wanted = true;
      if (a.timeline.phase === 'working' || a.timeline.phase === 'leaving') {
        if (a.kind === 'truck') {
          if (a.dwell === null) {
            a.dwell = EMPTY_MS;
            this.emptied++;
          }
          a.dwell = Math.max(0, a.dwell - dtMs);
          wanted = a.dwell > 0;
        } else {
          wanted = false;
        }
      }
      a.timeline.step(dtMs, wanted);
      if (a.timeline.phase === 'gone') a.done = true;
    }
    this.actors = this.actors.filter((a) => !a.done);
  }

  states(): RecyclingActorState[] {
    return this.actors.map((a) => {
      const at = pointAt(a.route, a.timeline.s);
      const phase = a.timeline.phase;
      return {
        id: a.id,
        kind: a.kind,
        x: at.x,
        z: at.z,
        heading: phase === 'leaving' ? at.heading + Math.PI : at.heading,
        carrying: a.kind === 'figure' && phase === 'arriving',
      };
    });
  }
}
