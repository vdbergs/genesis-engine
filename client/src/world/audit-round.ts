/**
 * The audit round as pure state: when an audit starts the auditor's car visits each busy line in
 * turn, then the auditor's office; once the report is written the auditor walks to the performance
 * review office; once it is handed on the performance reviewer walks to HQ. No three.js in here.
 */

import { COMMUTER_SPEED, HQ_NODE, type RoadGraph } from './commuters';
import { CAR_SPEED, shortestPath } from './trips';
import { makeRoute, pointAt, type Route } from './visits';
import type { Vec2 } from './visuals';

export const AUDITOR_OFFICE_NODE = 'yard:auditors-office';
export const REVIEW_OFFICE_NODE = 'yard:performance-review-office';
/** How long the car stops at each busy line. */
export const LINE_DWELL_MS = 600;

export interface AuditChange {
  phase: 'started' | 'report_written' | 'handed_to_ceo';
  timestamp: number;
}

export interface AuditSpot {
  x: number;
  z: number;
  heading: number;
}

export interface AuditRoundView {
  /** The nodes reached so far, in order: lines, auditor's office, performance review office, HQ. */
  stops: string[];
  car: AuditSpot | null;
  auditor: AuditSpot | null;
  reviewer: AuditSpot | null;
  auditorOfficeBusy: boolean;
  reviewOfficeBusy: boolean;
}

/** Someone moving along the roads from one node to another. */
interface Mover {
  route: Route;
  s: number;
  to: string;
}

const SEEN = 100;

export class AuditRound {
  graph: RoadGraph = { nodes: new Map(), edges: new Set() };
  private readonly seen = new Set<string>();
  private active = false;
  private stops: string[] = [];
  private visited: string[] = [];
  private pending: string[] = [];
  private carAt: string | null = null;
  private car: Mover | null = null;
  private dwell = 0;
  private carDone = false;
  private reportWritten = false;
  private handed = false;
  private auditorAt: string | null = null;
  private auditor: Mover | null = null;
  private auditorArrived = false;
  private reviewer: Mover | null = null;
  private reviewerStarted = false;

  /**
   * Take an audit event. `busy` is the factories with a busy line when it starts. History from a
   * snapshot (`live` false) does not animate: that round is long over.
   */
  apply(change: AuditChange, busy: readonly string[], live = true): void {
    const key = `${change.phase}|${change.timestamp}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.seen.size > SEEN) this.seen.delete(this.seen.values().next().value as string);
    if (!live) return;
    if (change.phase === 'started') {
      this.reset();
      this.active = true;
      this.pending = [...busy.map((f) => `yard:${f}`), AUDITOR_OFFICE_NODE].filter((n) => this.graph.nodes.has(n));
      this.stops = [...this.pending];
      // The car appears at the first stop; it does not detour through HQ.
      const first = this.pending.shift();
      if (first) this.arriveCar(first);
      else this.carDone = true;
      return;
    }
    if (!this.active) return;
    this.reportWritten = true;
    if (change.phase === 'handed_to_ceo') this.handed = true;
  }

  private reset(): void {
    this.stops = [];
    this.visited = [];
    this.pending = [];
    this.carAt = null;
    this.car = null;
    this.dwell = 0;
    this.carDone = false;
    this.reportWritten = false;
    this.handed = false;
    this.auditorAt = null;
    this.auditor = null;
    this.auditorArrived = false;
    this.reviewer = null;
    this.reviewerStarted = false;
  }

  private arriveCar(node: string): void {
    this.carAt = node;
    this.car = null;
    this.visited.push(node);
    this.dwell = node === AUDITOR_OFFICE_NODE ? 0 : LINE_DWELL_MS;
  }

  private mover(from: string, to: string): Mover | null {
    const path = shortestPath(this.graph, from, to);
    if (!path) return null;
    const points = path.map((n) => this.graph.nodes.get(n)).filter((p): p is Vec2 => p !== undefined);
    return { route: makeRoute(points), s: 0, to };
  }

  /** Advance `m` by `dtMs` at `speed`; true once it has arrived. */
  private advance(m: Mover, speed: number, dtMs: number): boolean {
    m.s = Math.min(m.s + (speed * dtMs) / 1000, m.route.length);
    return m.s >= m.route.length;
  }

  step(dtMs: number): void {
    if (!this.active) return;
    this.stepCar(dtMs);
    this.stepAuditor(dtMs);
    this.stepReviewer(dtMs);
  }

  private stepCar(dtMs: number): void {
    if (this.carDone) return;
    if (this.car) {
      if (!this.advance(this.car, CAR_SPEED, dtMs)) return;
      this.arriveCar(this.car.to);
      return;
    }
    if (this.dwell > 0) {
      this.dwell -= dtMs;
      if (this.dwell > 0) return;
    }
    if (this.carAt === AUDITOR_OFFICE_NODE) {
      this.carDone = true;
      return;
    }
    // A stop the roads do not reach is skipped, never thrown on.
    while (this.carAt && this.pending.length > 0) {
      const next = this.pending.shift()!;
      const move = this.mover(this.carAt, next);
      if (!move) {
        this.stops = this.stops.filter((n) => n !== next);
        continue;
      }
      this.car = move;
      return;
    }
    this.carDone = true;
  }

  private stepAuditor(dtMs: number): void {
    // A report written before the car is at the office waits for it.
    if (!this.auditor && !this.auditorArrived && this.reportWritten && this.carDone) {
      this.auditorAt = AUDITOR_OFFICE_NODE;
      this.auditor = this.mover(AUDITOR_OFFICE_NODE, REVIEW_OFFICE_NODE);
      if (!this.auditor) this.auditorArrived = true;
    }
    if (this.auditor && this.advance(this.auditor, COMMUTER_SPEED, dtMs)) {
      this.auditorAt = this.auditor.to;
      this.auditor = null;
      this.auditorArrived = true;
      this.visited.push(REVIEW_OFFICE_NODE);
    }
  }

  private stepReviewer(dtMs: number): void {
    if (!this.reviewerStarted && this.handed && this.auditorArrived) {
      this.reviewerStarted = true;
      this.auditorAt = null;
      this.reviewer = this.mover(REVIEW_OFFICE_NODE, HQ_NODE);
      if (!this.reviewer) this.finish();
    }
    if (this.reviewer && this.advance(this.reviewer, COMMUTER_SPEED, dtMs)) {
      this.reviewer = null;
      this.visited.push(HQ_NODE);
      this.finish();
    }
  }

  /** The round is over: the car and figures go, the markers are off. */
  private finish(): void {
    this.active = false;
    this.car = null;
    this.carAt = null;
    this.auditor = null;
    this.auditorAt = null;
    this.reviewer = null;
  }

  private spot(node: string | null, m: Mover | null): AuditSpot | null {
    if (m) return pointAt(m.route, m.s);
    const p = node ? this.graph.nodes.get(node) : undefined;
    return p ? { x: p.x, z: p.z, heading: 0 } : null;
  }

  view(): AuditRoundView {
    return {
      stops: [...this.visited],
      car: this.active ? this.spot(this.carAt, this.car) : null,
      auditor: this.active && (this.auditor || this.auditorAt) ? this.spot(this.auditorAt, this.auditor) : null,
      reviewer: this.reviewer ? this.spot(null, this.reviewer) : null,
      auditorOfficeBusy: this.active && !this.reportWritten,
      reviewOfficeBusy: this.active && this.reportWritten && !this.handed,
    };
  }
}
