/**
 * The lunch break's walkers: while the drain gate is closed, each worker whose ticket has finished
 * walks from its line to the canteen; when the break ends they all walk back and disappear at the
 * yard. Driven by state (is lunch on, who is idle), not by
 * events, so a reload in the middle of the break rebuilds the same picture. No WebGL.
 */

import { COMMUTER_SPEED, type RoadGraph } from './commuters';
import { shortestPath } from './trips';
import { makeRoute, pointAt, VisitTimeline, type Route } from './visits';

/** The yard at the canteen's front on the road graph. */
export const CANTEEN_NODE = 'yard:canteen';

export interface LunchWalker {
  /** The worker key, `factory:agent`. */
  key: string;
  x: number;
  z: number;
  heading: number;
}

interface Figure {
  key: string;
  from: string;
  to: string;
  /** Null when the canteen is not on the map: the figure is simply there. */
  trip: { route: Route; timeline: VisitTimeline } | null;
  returning: boolean;
}

/** The line a worker key belongs to: everything before the agent id. */
const factoryOf = (key: string): string => key.slice(0, Math.max(key.lastIndexOf(':'), 0));

export class LunchTrips {
  private figures = new Map<string, Figure>();

  constructor(public graph: RoadGraph) {}

  /**
   * Bring the walkers in line with the state. `idle` are the workers with no ticket now: during the
   * break each one goes to lunch (the closed gate lets no new ticket start), so a reload mid-break
   * seats everyone who has already finished.
   */
  sync(lunchOn: boolean, idle: readonly string[]): void {
    if (!lunchOn) {
      for (const figure of [...this.figures.values()]) {
        if (figure.returning) continue;
        const yard = `yard:${factoryOf(figure.key)}`;
        const trip = this.trip(CANTEEN_NODE, yard);
        if (trip) this.figures.set(figure.key, { key: figure.key, from: CANTEEN_NODE, to: yard, trip, returning: true });
        else this.figures.delete(figure.key);
      }
      return;
    }
    for (const key of idle) {
      if (this.figures.has(key)) continue;
      const yard = `yard:${factoryOf(key)}`;
      this.figures.set(key, { key, from: yard, to: CANTEEN_NODE, trip: this.trip(yard, CANTEEN_NODE), returning: false });
    }
  }

  step(dtMs: number): void {
    for (const figure of this.figures.values()) figure.trip?.timeline.step(dtMs, true);
    for (const [key, figure] of this.figures) {
      if (figure.returning && (figure.trip === null || figure.trip.timeline.phase === 'working')) this.figures.delete(key);
    }
  }

  /** Where each figure is now, for the mesh. */
  view(): LunchWalker[] {
    const canteen = this.graph.nodes.get(CANTEEN_NODE);
    return [...this.figures.values()].flatMap((figure) => {
      if (figure.trip) return [{ key: figure.key, ...pointAt(figure.trip.route, figure.trip.timeline.s) }];
      return canteen ? [{ key: figure.key, x: canteen.x, z: canteen.z, heading: 0 }] : [];
    });
  }

  /** The node pairs of the walks under way or finished, for tests. */
  routes(): { key: string; from: string; to: string; returning: boolean }[] {
    return [...this.figures.values()].map((f) => ({ key: f.key, from: f.from, to: f.to, returning: f.returning }));
  }

  private trip(from: string, to: string): Figure['trip'] {
    const path = shortestPath(this.graph, from, to);
    if (!path) return null;
    const route = makeRoute(path.map((n) => ({ ...this.graph.nodes.get(n)! })));
    return { route, timeline: new VisitTimeline({ length: route.length, speed: () => COMMUTER_SPEED }) };
  }
}
