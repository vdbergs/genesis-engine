/**
 * The plane's cargo truck: when a flight ships, the truck leaves the warehouse with the crates,
 * drives out of its driveway, along the north street and down the cargo road to the apron, and
 * then drives back. Pure state-to-animation logic (no WebGL): shipped flights become queued runs,
 * run one at a time, always along the road graph.
 */

import { routePoints, type RoadGraph } from './commuters';
import { crateCount } from './flights';
import { CAR_SPEED, WAREHOUSE_NODE } from './trips';
import type { Traffic } from './traffic';
import { makeRoute, pointAt, VisitTimeline } from './visits';

/** The apron's yard on the road graph. */
export const APRON_NODE = 'yard:apron';
const TRUCK_ID = 'cargo-truck';

export interface CargoTruckState {
  x: number;
  z: number;
  heading: number;
  /** Crates on the back: the run's crates on the way out, none on the way home. */
  loaded: number;
}

interface Leg {
  points: ReturnType<typeof makeRoute>;
  timeline: VisitTimeline;
}

export class CargoTruck {
  /** Crates per queued run. */
  private queue: number[] = [];
  private current: { crates: number; legs: Leg[]; leg: number } | null = null;

  /** The stop signs the truck obeys; without it the truck drives freely. */
  traffic: Traffic | null = null;

  constructor(public graph: RoadGraph) {}

  /** A flight shipped `count` tickets: queue one run to the apron. */
  ship(count: number): void {
    this.queue.push(crateCount(count).crates);
  }

  /** The truck on the road, or null when it stands at the warehouse. */
  state(): CargoTruckState | null {
    const run = this.current;
    if (!run) return null;
    const leg = run.legs[run.leg]!;
    return { ...pointAt(leg.points, leg.timeline.s), loaded: run.leg === 0 ? run.crates : 0 };
  }

  step(dt: number): void {
    for (let guard = 0; guard < 8; guard++) {
      if (!this.current) {
        const crates = this.queue.shift();
        if (crates === undefined) return;
        this.current = this.start(crates);
        continue;
      }
      const run = this.current;
      const leg = run.legs[run.leg]!;
      const before = leg.timeline.s;
      leg.timeline.step(dt, true);
      if (this.traffic) {
        const free = leg.timeline.s - before;
        const allowed = this.traffic.advance(TRUCK_ID, leg.points, before, free, dt);
        if (allowed < free) {
          leg.timeline.s = before + allowed;
          leg.timeline.phase = 'arriving';
        }
      }
      dt = 0;
      if (leg.timeline.phase !== 'working') return;
      this.traffic?.release(TRUCK_ID);
      if (run.leg === 0) {
        run.leg = 1;
        continue;
      }
      this.current = null;
      return;
    }
  }

  private start(crates: number): { crates: number; legs: Leg[]; leg: number } | null {
    // No warehouse or apron on the map yet (or no road between them): the crates go without a drive.
    const points = routePoints(this.graph, WAREHOUSE_NODE, APRON_NODE);
    if (!points || points.length < 2) return null;
    const leg = (route: typeof points): Leg => {
      const r = makeRoute(route);
      return { points: r, timeline: new VisitTimeline({ length: r.length, speed: () => CAR_SPEED }) };
    };
    return { crates, legs: [leg(points), leg([...points].reverse())], leg: 0 };
  }
}
