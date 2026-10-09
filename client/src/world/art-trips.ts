/**
 * The art room's trips: a design request sends a figure walking from the requesting line to the
 * art room, where it stands with the artist while the session runs; when the design is done a
 * small truck drives from the art room to the line that asked, or to HQ when the request went to
 * the owner's review inbox. Pure state-to-animation logic (no WebGL), fed by the summary events.
 */

import type { WorldEvent } from '@world/types';
import { COMMUTER_SPEED, HQ_NODE, type RoadGraph } from './commuters';
import { CAR_SPEED, shortestPath } from './trips';
import { makeRoute, pointAt, VisitTimeline, type Route } from './visits';

/** The yard at the art room's front on the road graph. */
export const ART_NODE = 'yard:art-room';

export interface ArtMover {
  /** The line that asked. */
  factory: string;
  x: number;
  z: number;
  heading: number;
}

export interface ArtView {
  /** Figures walking to the art room, or standing there while their design is made. */
  walkers: ArtMover[];
  /** Trucks on the road with a finished design. */
  trucks: ArtMover[];
  /** At least one request is being worked on at the desk. */
  artistBusy: boolean;
}

interface Trip {
  factory: string;
  /** The node names the trip runs between, for tests and the mesh. */
  from: string;
  to: string;
  route: Route;
  timeline: VisitTimeline;
}

export class ArtRoomTrips {
  /** One walker per line with an open request. */
  private walkers = new Map<string, Trip>();
  private truckTrips: Trip[] = [];
  /** Lines with an open request whose figure has no walk to make (the art room is not on the map). */
  private seated = new Set<string>();

  constructor(public graph: RoadGraph) {}

  /** Start a trip for a summary event that carries a design phase; anything else is ignored. */
  apply(event: WorldEvent): void {
    if (event.kind !== 'summary' || !event.design) return;
    const yard = `yard:${event.factory}`;
    if (event.design.phase === 'requested') {
      this.walkers.delete(event.factory);
      const trip = this.trip(event.factory, yard, ART_NODE, COMMUTER_SPEED);
      if (trip) this.walkers.set(event.factory, trip);
      else this.seated.add(event.factory);
      return;
    }
    this.walkers.delete(event.factory);
    this.seated.delete(event.factory);
    const truck = this.trip(event.factory, ART_NODE, event.design.askOwner ? HQ_NODE : yard, CAR_SPEED);
    if (truck) this.truckTrips.push(truck);
  }

  step(dtMs: number): void {
    for (const trip of this.walkers.values()) trip.timeline.step(dtMs, true);
    for (const trip of this.truckTrips) trip.timeline.step(dtMs, true);
    this.truckTrips = this.truckTrips.filter((t) => t.timeline.phase !== 'working');
  }

  view(): ArtView {
    const at = (trip: Trip): ArtMover => ({ factory: trip.factory, ...pointAt(trip.route, trip.timeline.s) });
    const arrived = [...this.walkers.values()].some((t) => t.timeline.phase === 'working');
    return {
      walkers: [...this.walkers.values()].map(at),
      trucks: this.truckTrips.map(at),
      artistBusy: arrived || this.seated.size > 0,
    };
  }

  /** The node pairs of the trips under way, for tests. */
  routes(): { kind: 'walker' | 'truck'; factory: string; from: string; to: string }[] {
    return [
      ...[...this.walkers.values()].map((t) => ({ kind: 'walker' as const, factory: t.factory, from: t.from, to: t.to })),
      ...this.truckTrips.map((t) => ({ kind: 'truck' as const, factory: t.factory, from: t.from, to: t.to })),
    ];
  }

  private trip(factory: string, from: string, to: string, speed: number): Trip | null {
    const path = shortestPath(this.graph, from, to);
    if (!path) return null;
    const route = makeRoute(path.map((n) => ({ ...this.graph.nodes.get(n)! })));
    return { factory, from, to, route, timeline: new VisitTimeline({ length: route.length, speed: () => speed }) };
  }
}
