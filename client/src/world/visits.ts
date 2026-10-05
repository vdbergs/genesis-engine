/**
 * Rescue visits and the cleaning crew, as pure state-to-animation logic: which
 * visitors a factory should show, which phase each is in and where along its route
 * it stands. No WebGL in here.
 */

import type { Agent, Factory } from '@world/types';
import type { Vec2 } from './visuals';

export type VisitKind = 'senior' | 'chief' | 'crew';
export type VisitPhase = 'arriving' | 'working' | 'leaving' | 'gone';

/** Rescue engineers travel faster than a worker strolls; the crew walks. */
export const SENIOR_SPEED = 4.5;
export const CREW_SPEED = 4;

/** A visitor a factory should show, derived from the snapshot. */
export interface VisitWant {
  key: string;
  kind: VisitKind;
  zoneId: string;
  agentId: string;
}

/** Rescue agents in a factory become visitors from HQ rather than figures in the zone. */
export function isRescue(agent: Agent): boolean {
  return agent.role === 'rescue-senior' || agent.role === 'rescue-chief';
}

/** Agents the zone does not draw itself: the crew and rescues arrive from outside. */
export function isVisitor(agent: Agent): boolean {
  return isRescue(agent) || agent.role === 'cleaning-crew';
}

function visitKind(agent: Agent): VisitKind | null {
  if (agent.role === 'rescue-senior') return 'senior';
  if (agent.role === 'rescue-chief') return 'chief';
  if (agent.role === 'cleaning-crew') return 'crew';
  return null;
}

/** One visitor per rescue or crew agent; the key includes the agent's id so a visit survives snapshots. */
export function visitWants(factory: Pick<Factory, 'zones'>): VisitWant[] {
  const wants: VisitWant[] = [];
  for (const zone of factory.zones) {
    for (const agent of zone.agents) {
      const kind = visitKind(agent);
      if (!kind) continue;
      wants.push({ key: `${kind}:${agent.id}`, kind, zoneId: zone.id, agentId: agent.id });
    }
  }
  return wants;
}

export interface Route {
  points: Vec2[];
  /** Distance from the start to each point. */
  cumulative: number[];
  length: number;
}

export function makeRoute(points: Vec2[]): Route {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    cumulative.push((cumulative[i - 1] ?? 0) + Math.hypot(b.x - a.x, b.z - a.z));
  }
  return { points, cumulative, length: cumulative[cumulative.length - 1] ?? 0 };
}

/** Position and heading (radians about y, 0 facing +z) `s` along a route; clamped to its ends. */
export function pointAt(route: Route, s: number): { x: number; z: number; heading: number } {
  const d = Math.min(Math.max(s, 0), route.length);
  let i = 1;
  while (i < route.points.length - 1 && (route.cumulative[i] ?? 0) < d) i++;
  const a = route.points[i - 1] ?? { x: 0, z: 0 };
  const b = route.points[i] ?? a;
  const from = route.cumulative[i - 1] ?? 0;
  const span = (route.cumulative[i] ?? 0) - from;
  const t = span > 0 ? (d - from) / span : 1;
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    heading: Math.atan2(b.x - a.x, b.z - a.z),
  };
}

export interface TimelineOptions {
  /** Distance to travel. */
  length: number;
  /** Units per second at distance `s` along the route. */
  speed: (s: number) => number;
}

/**
 * Where a visit is: walking out, working, or walking back. Distance-based and
 * advanced by elapsed time, so it is smooth at any frame rate. Someone no longer
 * wanted turns round wherever they are; someone wanted again turns back.
 */
export class VisitTimeline {
  phase: VisitPhase = 'arriving';
  /** Distance travelled along the route. */
  s = 0;

  constructor(private opts: TimelineOptions) {}

  setLength(length: number): void {
    this.opts = { ...this.opts, length };
    this.s = Math.min(this.s, length);
  }

  step(dtMs: number, wanted: boolean): void {
    const dt = Math.max(dtMs, 0) / 1000;
    switch (this.phase) {
      case 'gone':
        if (wanted) this.phase = 'arriving';
        return;
      case 'arriving':
        if (!wanted) {
          this.phase = 'leaving';
          return;
        }
        this.s += this.opts.speed(this.s) * dt;
        if (this.s >= this.opts.length) {
          this.s = this.opts.length;
          this.phase = 'working';
        }
        return;
      case 'working':
        if (!wanted) this.phase = 'leaving';
        return;
      case 'leaving':
        if (wanted) {
          this.phase = 'arriving';
          return;
        }
        this.s -= this.opts.speed(this.s) * dt;
        if (this.s <= 0) {
          this.s = 0;
          this.phase = 'gone';
        }
        return;
    }
  }
}

export interface VisitState {
  key: string;
  kind: VisitKind;
  zoneId: string;
  phase: VisitPhase;
  x: number;
  z: number;
  heading: number;
}

interface Visit {
  want: VisitWant;
  route: Route;
  timeline: VisitTimeline;
  wanted: boolean;
}

/**
 * The visits of one factory: a timeline per rescue or crew agent. `sync` starts
 * visits for new agents and sends those no longer present home; `step` advances all
 * by elapsed time; `states` says where each stands on its route.
 */
export class VisitTracker {
  private visits = new Map<string, Visit>();

  /** `routeFor` gives the route from HQ to a zone, or null if the zone has none. */
  constructor(private routeFor: (zoneId: string) => Route | null) {}

  sync(factory: Pick<Factory, 'zones'>): void {
    const wants = visitWants(factory);
    const keys = new Set(wants.map((w) => w.key));
    for (const v of this.visits.values()) if (!keys.has(v.want.key)) v.wanted = false;
    for (const want of wants) {
      const route = this.routeFor(want.zoneId);
      if (!route) continue;
      const existing = this.visits.get(want.key);
      if (existing) {
        existing.want = want;
        existing.route = route;
        existing.wanted = true;
        existing.timeline.setLength(route.length);
        continue;
      }
      const speed = want.kind === 'crew' ? CREW_SPEED : SENIOR_SPEED;
      this.visits.set(want.key, {
        want,
        route,
        timeline: new VisitTimeline({ length: route.length, speed: () => speed }),
        wanted: true,
      });
    }
  }

  step(dtMs: number): void {
    for (const [key, v] of this.visits) {
      v.timeline.step(dtMs, v.wanted);
      if (v.timeline.phase === 'gone' && !v.wanted) this.visits.delete(key);
    }
  }

  states(): VisitState[] {
    return [...this.visits.values()].map((v) => ({
      key: v.want.key,
      kind: v.want.kind,
      zoneId: v.want.zoneId,
      phase: v.timeline.phase,
      ...pointAt(v.route, v.timeline.s),
    }));
  }
}
