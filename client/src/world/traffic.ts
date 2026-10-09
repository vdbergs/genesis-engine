/**
 * Stop signs for cars: a driver stops at the stop line of every crossing it meets, holds for a
 * moment, then crosses once nobody is in the crossing or about to arrive on the other street
 * (first to stop goes first). Drivers on the same street keep a gap. Pure logic, no WebGL, no
 * randomness and no wall-clock time: the same calls give the same positions.
 */

import type { TownCrossing } from './town';
import { pointAt, type Route } from './visits';

/** How long a car holds at the stop line. */
export const STOP_HOLD_MS = 1000;
/** A car on the other street closer than this many seconds to its stop line holds the crossing back. */
export const GAP_S = 2;
/** Distance kept behind the driver in front. */
export const FOLLOW_GAP = 5;

/** How far a route may be from a stop or a crossing's centre and still pass through it. */
const ON_ROUTE = 2;
/** How far a driver ahead may be from a route and still count as on the same street. */
const SAME_LANE = 1.5;
const EPS = 1e-6;

interface Gate {
  crossing: string;
  /** Which street the driver travels along: 'ns' (north-south) or 'ew'. */
  axis: 'ns' | 'ew';
  /** Distance along the route of the stop line and of the crossing's far edge. */
  stopS: number;
  exitS: number;
}

interface Driver {
  route: Route;
  gates: Gate[];
  s: number;
  phase: 'rolling' | 'waiting' | 'crossing';
  gate: Gate | null;
  hold: number;
  order: number;
  cleared: Set<string>;
  /** The last step moved the driver (a driver held up behind another does not block a crossing). */
  moving: boolean;
}

/** The nearest point of `route` to `p`: its distance away and how far along the route it is. */
function project(route: Route, p: { x: number; z: number }): { dist: number; s: number } {
  let best = { dist: Infinity, s: 0 };
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1]!;
    const b = route.points[i]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(Math.max(((p.x - a.x) * dx + (p.z - a.z) * dz) / len2, 0), 1) : 0;
    const dist = Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
    if (dist < best.dist) best = { dist, s: (route.cumulative[i - 1] ?? 0) + Math.sqrt(len2) * t };
  }
  return best;
}

export class Traffic {
  private drivers = new Map<string, Driver>();
  private gatesOf = new WeakMap<Route, Gate[]>();
  private counter = 0;
  private readonly gapDistance: number;

  /** `speed` is the cars' speed, which turns the time gap into a distance. */
  constructor(
    private crossings: readonly TownCrossing[],
    speed: number,
  ) {
    this.gapDistance = GAP_S * speed;
  }

  /** The driver is gone (arrived, removed or halted): free its place. */
  release(id: string): void {
    this.drivers.delete(id);
  }

  /**
   * How far driver `id` may move on `route` this step: `ds` was the free movement from distance `s`,
   * `dtMs` the time the step took. Returns a distance between 0 and `ds`.
   */
  advance(id: string, route: Route, s: number, ds: number, dtMs: number): number {
    let d = this.drivers.get(id);
    if (!d || d.route !== route) {
      d = { route, gates: this.gates(route), s, phase: 'rolling', gate: null, hold: 0, order: 0, cleared: new Set(), moving: true };
      this.drivers.set(id, d);
    }
    d.s = s;
    let allowed = Math.max(ds, 0);
    allowed = Math.min(allowed, Math.max(this.followLimit(id, d) - s, 0));
    if (d.phase === 'crossing' && d.gate && s >= d.gate.exitS) {
      d.cleared.add(d.gate.crossing);
      d.phase = 'rolling';
      d.gate = null;
    }
    if (d.phase === 'rolling') {
      const gate = this.pending(d);
      if (gate && s + allowed >= gate.stopS - EPS) {
        allowed = Math.max(gate.stopS - s, 0);
        d.phase = 'waiting';
        d.gate = gate;
        d.hold = STOP_HOLD_MS;
        d.order = this.counter++;
      }
    } else if (d.phase === 'waiting') {
      d.hold -= Math.max(dtMs, 0);
      if (d.hold <= 0 && this.mayEnter(id, d)) d.phase = 'crossing';
      else allowed = 0;
    }
    d.moving = allowed > 0;
    return allowed;
  }

  /** The next crossing a driver has yet to stop at. */
  private pending(d: Driver): Gate | undefined {
    return d.gates.find((g) => !d.cleared.has(g.crossing) && d.s <= g.stopS + EPS);
  }

  private mayEnter(id: string, d: Driver): boolean {
    const gate = d.gate!;
    for (const [otherId, o] of this.drivers) {
      if (otherId === id) continue;
      if (o.gate?.crossing === gate.crossing && (o.phase === 'crossing' || (o.phase === 'waiting' && o.order < d.order))) return false;
      if (o.phase !== 'rolling' || !o.moving) continue;
      const next = this.pending(o);
      if (next && next.crossing === gate.crossing && next.axis !== gate.axis && next.stopS - o.s <= this.gapDistance) return false;
    }
    return true;
  }

  /** The furthest a driver may go along its route without closing in on the driver ahead on the same street. */
  private followLimit(id: string, d: Driver): number {
    let limit = Infinity;
    for (const [otherId, o] of this.drivers) {
      if (otherId === id) continue;
      const at = pointAt(o.route, o.s);
      const on = project(d.route, at);
      if (on.dist > SAME_LANE || on.s <= d.s + EPS) continue;
      if (Math.cos(pointAt(d.route, on.s).heading - at.heading) < 0.5) continue;
      limit = Math.min(limit, on.s - FOLLOW_GAP);
    }
    return limit;
  }

  /** The crossings a route passes through, in driving order. */
  private gates(route: Route): Gate[] {
    const known = this.gatesOf.get(route);
    if (known) return known;
    const gates: Gate[] = [];
    for (const crossing of this.crossings) {
      const centre = project(route, crossing.at);
      if (centre.dist > ON_ROUTE) continue;
      const stops = crossing.stops.map((stop) => ({ approach: stop.approach, ...project(route, stop.at) })).filter((p) => p.dist <= ON_ROUTE);
      const first = stops.reduce<(typeof stops)[number] | null>((best, p) => (!best || p.s < best.s ? p : best), null);
      if (!first) continue;
      const exitS = Math.max(centre.s, ...stops.map((p) => p.s));
      gates.push({
        crossing: crossing.id,
        axis: first.approach === 'north' || first.approach === 'south' ? 'ns' : 'ew',
        stopS: first.s,
        exitS,
      });
    }
    gates.sort((a, b) => a.stopS - b.stopS);
    this.gatesOf.set(route, gates);
    return gates;
  }
}
