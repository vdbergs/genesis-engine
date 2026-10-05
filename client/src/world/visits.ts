/**
 * Rescue visits and the cleaning crew, as pure state-to-animation logic: which
 * visitors a factory should show, which phase each is in, where along its route
 * it stands and how much of a zone's clutter is swept. No WebGL in here; the
 * meshes in visitors.ts only draw what this says.
 */

import type { Agent, Factory, Zone } from '@world/types';
import type { Vec2 } from './visuals';
import { clutterCount, zoneContextFill, zoneIssue } from './visuals';

export type VisitKind = 'senior' | 'chief' | 'crew';
export type VisitPhase = 'arriving' | 'working' | 'leaving' | 'gone';
/** A compact sweeps the clutter; clearing at issue end sweeps everything and wipes the board. */
export type SweepMode = 'compact' | 'clear';

/** Rescue engineers travel faster than a worker strolls; the kart faster still. */
export const SENIOR_SPEED = 4.5;
export const KART_SPEED = 10;
export const CREW_SPEED = 4;
/** How long the crew sweeps for, at least. */
export const SWEEP_MS: Record<SweepMode, number> = { compact: 4000, clear: 5500 };
/** Gap along the route between crew members walking in file. */
export const CREW_LAG = 0.9;
export const CREW_SIZE = 3;

/** A visitor a factory should show, derived from the snapshot. */
export interface RescueWant {
  key: string;
  kind: 'senior' | 'chief';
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

/** One visitor per rescue agent; the key is the agent's id so a visit survives snapshots. */
export function rescueWants(factory: Pick<Factory, 'zones'>): RescueWant[] {
  const wants: RescueWant[] = [];
  for (const zone of factory.zones) {
    for (const agent of zone.agents) {
      if (!isRescue(agent)) continue;
      wants.push({
        key: `rescue:${agent.id}`,
        kind: agent.role === 'rescue-chief' ? 'chief' : 'senior',
        zoneId: zone.id,
        agentId: agent.id,
      });
    }
  }
  return wants;
}

/** Models run by Claude are not local; anything else (muse, qwen, ...) is. */
export function isLocalModel(model: string): boolean {
  return !/^(claude|opus|sonnet|haiku|fable)/i.test(model);
}

/** True while something in the zone is being compacted, so the crew stays. */
export function zoneCompacting(zone: Zone): boolean {
  return zone.agents.some((a) => a.activity === 'compacting' || a.role === 'cleaning-crew');
}

/** True if a local model is being compacted, so the worker gets a clipboard handoff. */
export function zoneHandoff(zone: Zone): boolean {
  return zone.agents.some((a) => a.activity === 'compacting' && isLocalModel(a.model));
}

/** What a zone looked like, for spotting the moments the crew is called. */
export interface ZoneSummary {
  issue: number | null;
  clutter: number;
  compacting: boolean;
}

export function summariseZone(zone: Zone): ZoneSummary {
  return {
    issue: zoneIssue(zone),
    clutter: clutterCount(zoneContextFill(zone)),
    compacting: zoneCompacting(zone),
  };
}

/**
 * Whether the crew is called by the change from `prev` to `next`: a compact
 * starting, a `clear` (clutter reset mid-issue), or the issue ending.
 */
export function sweepTrigger(prev: ZoneSummary | null, next: ZoneSummary): SweepMode | null {
  const before = prev ?? { issue: null, clutter: 0, compacting: false };
  if (next.compacting && !before.compacting) return 'compact';
  if (next.compacting) return null;
  if (before.issue !== null && next.issue === null) return 'clear';
  if (before.clutter > 0 && next.clutter === 0) return 'clear';
  return null;
}

/** Clutter left behind by a sweep: pieces up to this many stay hidden until the zone really refills. */
export interface Latch {
  issue: number | null;
  count: number;
}

/** Keep a latch only while it still applies to this issue; it never exceeds the target. */
export function settleLatch(latch: Latch | null, issue: number | null, target: number): Latch | null {
  if (!latch || latch.issue !== issue || target === 0) return null;
  return { issue, count: Math.min(latch.count, target) };
}

/**
 * Clutter pieces to show. While a crew sweeps (`progress` 0..1) the pieces it
 * found clear away; once it has gone they stay gone, and only clutter beyond the
 * swept amount shows.
 */
export function shownClutter(target: number, latch: Latch | null, sweep: { base: number; progress: number } | null): number {
  if (sweep) return Math.min(target, Math.round(sweep.base * (1 - sweep.progress)));
  return Math.max(target - (latch?.count ?? 0), 0);
}

/** Detail level from camera distance: Far is the whole-town view. */
export type Detail = 'near' | 'far';
export const FAR_DISTANCE = 110;

export function detailFor(distance: number): Detail {
  return distance > FAR_DISTANCE ? 'far' : 'near';
}

/** What shows at a detail level: Far has pawns in transit only; Near has full figures and props. */
export function visibleParts(
  detail: Detail,
  phase: VisitPhase,
): { pawn: boolean; figures: boolean; props: boolean } {
  if (phase === 'gone') return { pawn: false, figures: false, props: false };
  if (detail === 'near') return { pawn: false, figures: true, props: true };
  const inTransit = phase === 'arriving' || phase === 'leaving';
  return { pawn: inTransit, figures: false, props: false };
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
    cumulative.push(cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  }
  return { points, cumulative, length: cumulative[cumulative.length - 1] };
}

/** Position and heading (radians about y, 0 facing +z) `s` along a route; clamped to its ends. */
export function pointAt(route: Route, s: number): { x: number; z: number; heading: number } {
  const d = Math.min(Math.max(s, 0), route.length);
  let i = 1;
  while (i < route.points.length - 1 && route.cumulative[i] < d) i++;
  const a = route.points[i - 1];
  const b = route.points[i];
  const span = route.cumulative[i] - route.cumulative[i - 1];
  const t = span > 0 ? (d - route.cumulative[i - 1]) / span : 1;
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
  /** Least time to spend working before leaving, even if no longer wanted. */
  minWorkMs?: number;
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
  workedMs = 0;

  constructor(private opts: TimelineOptions) {}

  setLength(length: number): void {
    this.opts = { ...this.opts, length };
    this.s = Math.min(this.s, length);
  }

  /** Share of the minimum work time done, 0..1; 1 once leaving. */
  get progress(): number {
    const min = this.opts.minWorkMs ?? 0;
    if (this.phase === 'leaving' || this.phase === 'gone') return 1;
    return min > 0 ? Math.min(this.workedMs / min, 1) : 0;
  }

  step(dtMs: number, wanted: boolean): void {
    const dt = Math.max(dtMs, 0) / 1000;
    const min = this.opts.minWorkMs ?? 0;
    switch (this.phase) {
      case 'gone':
        if (wanted) this.phase = 'arriving';
        return;
      case 'arriving':
        if (!wanted && min === 0) {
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
        this.workedMs += dtMs;
        if (!wanted && this.workedMs >= min) this.phase = 'leaving';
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
