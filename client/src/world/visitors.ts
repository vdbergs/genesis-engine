/**
 * Visitors to a factory: the senior engineer (Sonnet rescue, on foot), the chief
 * engineer (Opus rescue, by go-kart) and the cleaning crew with its sweeper cart.
 * All positions are factory-local. What happens when is decided by visits.ts; this
 * only places figures and props from it. Geometry and materials are shared by every
 * visitor, so removing one disposes nothing.
 */

import * as THREE from 'three';
import { AgentFigure, ROLE_COLORS } from './figures';
import { GE } from './palette';
import { PARK_INDEX, visitRoute } from './roads';
import {
  CREW_LAG,
  CREW_SIZE,
  CREW_SPEED,
  KART_SPEED,
  SENIOR_SPEED,
  SWEEP_MS,
  VisitTimeline,
  detailFor,
  pointAt,
  visibleParts,
  type Detail,
  type RescueWant,
  type Route,
  type SweepMode,
  type VisitKind,
  type VisitPhase,
} from './visits';
import type { VisibleRole } from '@world/types';
import type { Vec2 } from './visuals';

const kartBody = new THREE.BoxGeometry(0.9, 0.3, 1.5);
const kartNose = new THREE.BoxGeometry(0.7, 0.14, 0.2);
const kartSeat = new THREE.BoxGeometry(0.5, 0.35, 0.12);
const wheelGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.14, 8);
const cartBed = new THREE.BoxGeometry(0.8, 0.3, 1.0);
const cartHandle = new THREE.BoxGeometry(0.7, 0.05, 0.05);
const pawnBody = new THREE.ConeGeometry(0.22, 0.8, 8);
const pawnHead = new THREE.SphereGeometry(0.15, 8, 6);

const terracottaMat = new THREE.MeshLambertMaterial({ color: GE.terracotta });
const brassMat = new THREE.MeshLambertMaterial({ color: GE.brass });
const inkMat = new THREE.MeshLambertMaterial({ color: GE.ink });
const tidyMat = new THREE.MeshLambertMaterial({ color: GE.tidy });
const pawnMats = new Map<number, THREE.MeshLambertMaterial>();

function pawnMaterial(color: number): THREE.MeshLambertMaterial {
  let m = pawnMats.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color });
    pawnMats.set(color, m);
  }
  return m;
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const part = new THREE.Mesh(g, m);
  part.position.set(x, y, z);
  part.castShadow = true;
  return part;
}

function withWheels(group: THREE.Group, x: number, z: number, y: number): void {
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wheel = mesh(wheelGeo, inkMat, sx * x, y, sz * z);
      wheel.rotation.z = Math.PI / 2;
      group.add(wheel);
    }
  }
}

/** The chief engineer's small terracotta go-kart with brass trim. Faces +z. */
export function createKart(): THREE.Group {
  const kart = new THREE.Group();
  kart.add(mesh(kartBody, terracottaMat, 0, 0.3, 0));
  kart.add(mesh(kartNose, brassMat, 0, 0.32, 0.8));
  kart.add(mesh(kartSeat, brassMat, 0, 0.6, -0.55));
  withWheels(kart, 0.5, 0.5, 0.18);
  return kart;
}

/** The crew's sweeper cart: a tidy-green box on four wheels with a handle. Faces +z. */
export function createCart(): THREE.Group {
  const cart = new THREE.Group();
  cart.add(mesh(cartBed, tidyMat, 0, 0.3, 0));
  cart.add(mesh(cartHandle, brassMat, 0, 0.75, -0.55));
  withWheels(cart, 0.45, 0.35, 0.18);
  return cart;
}

/** A far-zoom stand-in for a figure: a cone and a head in the role colour. */
function createPawn(color: number): THREE.Group {
  const pawn = new THREE.Group();
  const m = pawnMaterial(color);
  pawn.add(mesh(pawnBody, m, 0, 0.4, 0));
  pawn.add(mesh(pawnHead, m, 0, 0.95, 0));
  pawn.scale.setScalar(1.8);
  return pawn;
}

interface Member {
  figure: AgentFigure;
  pawn: THREE.Group;
  route: Route;
  /** Distance behind the leader along the route, so a crew walks in file. */
  lag: number;
  /** Zone-local offset the member works at. */
  spot: Vec2;
}

/** Where the crew works: three along the front of the pad, the cart just beside it. */
const CREW_SPOTS: Vec2[] = [
  { x: -1, z: 1.3 },
  { x: 0, z: 1.3 },
  { x: 1, z: 1.3 },
];
const CART_SPOT: Vec2 = { x: 2, z: 1.4 };
const SENIOR_SPOT: Vec2 = { x: 0.3, z: 0.6 };
const CHIEF_SPOT: Vec2 = { x: 0.9, z: 0.6 };

interface Visit {
  key: string;
  kind: VisitKind;
  zoneId: string;
  zoneX: number;
  mode: SweepMode;
  handoff: boolean;
  group: THREE.Group;
  members: Member[];
  /** The kart (chief) or sweeper cart (crew). */
  vehicle: THREE.Group | null;
  vehicleRoute: Route | null;
  /** True while the chief sits in the kart. */
  driving: boolean;
  timeline: VisitTimeline;
  lastTimeMs: number | null;
}

export interface VisitInfo {
  key: string;
  kind: VisitKind;
  phase: VisitPhase;
  zoneId: string;
}

export class VisitorsMesh {
  readonly group = new THREE.Group();
  private readonly visits = new Map<string, Visit>();
  private zoneXs = new Map<string, number>();
  private compacting = new Set<string>();
  /** Rescue visits the snapshot still has an agent for; the rest walk home. */
  private rescueKeys = new Set<string>();
  private distance = 0;
  private detail: Detail = 'near';

  /** Distance of the factory from HQ, which sets how far the road runs. */
  setDistance(distance: number): void {
    if (distance === this.distance) return;
    this.distance = distance;
    for (const visit of this.visits.values()) this.reroute(visit);
  }

  /** Detail from the camera's distance to the factory. */
  setCameraDistance(distance: number): void {
    this.detail = detailFor(distance);
  }

  /**
   * Follow the snapshot: rescues for each rescue agent (leaving when it goes),
   * zone positions, and which zones are still compacting (the crew stays while so).
   */
  sync(rescues: readonly RescueWant[], zoneXs: ReadonlyMap<string, number>, compacting: ReadonlySet<string>): void {
    this.zoneXs = new Map(zoneXs);
    this.compacting = new Set(compacting);
    this.rescueKeys = new Set(rescues.map((w) => w.key));
    for (const want of rescues) {
      const zoneX = zoneXs.get(want.zoneId);
      if (zoneX === undefined) continue;
      const existing = this.visits.get(want.key);
      if (existing) {
        if (existing.zoneX !== zoneX) {
          existing.zoneX = zoneX;
          this.reroute(existing);
        }
        continue;
      }
      this.add(this.createRescue(want, zoneX));
    }
  }

  /** Send the crew to a zone; a crew already there just stays and sweeps the harder way if cleared. */
  callCrew(zoneId: string, mode: SweepMode, handoff: boolean): void {
    const zoneX = this.zoneXs.get(zoneId);
    if (zoneX === undefined) return;
    const key = `crew:${zoneId}`;
    const existing = this.visits.get(key);
    if (existing) {
      if (mode === 'clear') existing.mode = 'clear';
      existing.handoff ||= handoff;
      // Called again while leaving: they come back to finish.
      if (existing.timeline.phase === 'leaving') existing.timeline.step(0, true);
      return;
    }
    this.add(this.createCrew(zoneId, zoneX, mode, handoff));
  }

  private wantedNow(visit: Visit, rescueKeys: ReadonlySet<string>): boolean {
    if (visit.kind === 'crew') return visit.mode === 'compact' && this.compacting.has(visit.zoneId);
    return rescueKeys.has(visit.key);
  }

  /** Move and pose every visitor; time-based, so frame rate does not matter. */
  tick(timeMs: number): void {
    for (const [key, visit] of [...this.visits]) {
      const dtMs = visit.lastTimeMs === null ? 0 : Math.min(timeMs - visit.lastTimeMs, 100);
      visit.lastTimeMs = timeMs;
      visit.timeline.step(dtMs, this.wantedNow(visit, this.rescueKeys));
      if (visit.timeline.phase === 'gone') {
        this.group.remove(visit.group);
        this.visits.delete(key);
        continue;
      }
      this.pose(visit, timeMs);
    }
  }

  /** Sweep progress 0..1 for a zone's crew while one is present, else null. */
  crewProgress(zoneId: string): { progress: number; mode: SweepMode } | null {
    const visit = this.visits.get(`crew:${zoneId}`);
    if (!visit) return null;
    return { progress: visit.timeline.progress, mode: visit.mode };
  }

  /** True while any crew is on its way, sweeping or leaving. */
  get crewActive(): boolean {
    return [...this.visits.values()].some((v) => v.kind === 'crew');
  }

  get list(): VisitInfo[] {
    return [...this.visits.values()].map((v) => ({
      key: v.key,
      kind: v.kind,
      phase: v.timeline.phase,
      zoneId: v.zoneId,
    }));
  }

  /** Detach everything; figures and props share geometry and materials, so nothing is disposed. */
  dispose(): void {
    for (const visit of this.visits.values()) this.group.remove(visit.group);
    this.visits.clear();
  }

  private add(visit: Visit): void {
    this.visits.set(visit.key, visit);
    this.group.add(visit.group);
    this.pose(visit, visit.lastTimeMs ?? 0);
  }

  private routeFor(zoneX: number, spot: Vec2): Route {
    return visitRoute(this.distance, zoneX, spot);
  }

  private createRescue(want: RescueWant, zoneX: number): Visit {
    const role: VisibleRole = want.kind === 'chief' ? 'rescue-chief' : 'rescue-senior';
    const spot = want.kind === 'chief' ? CHIEF_SPOT : SENIOR_SPOT;
    const route = this.routeFor(zoneX, spot);
    const parkS = route.cumulative[PARK_INDEX];
    const timeline = new VisitTimeline({
      length: route.length,
      speed: want.kind === 'chief' ? (s) => (s < parkS ? KART_SPEED : SENIOR_SPEED) : () => SENIOR_SPEED,
    });
    const visit = this.blank(want.key, want.kind, want.zoneId, zoneX, 'compact', timeline);
    visit.members.push(this.member(role, route, 0, spot));
    if (want.kind === 'chief') {
      visit.vehicle = createKart();
      visit.vehicleRoute = route;
      visit.group.add(visit.vehicle);
    }
    visit.group.add(visit.members[0].figure.group, visit.members[0].pawn);
    return visit;
  }

  private createCrew(zoneId: string, zoneX: number, mode: SweepMode, handoff: boolean): Visit {
    const spots = [...CREW_SPOTS].slice(0, CREW_SIZE);
    const members = spots.map((spot, i) =>
      this.member('cleaning-crew', this.routeFor(zoneX, spot), (i + 1) * CREW_LAG, spot),
    );
    const cartRoute = this.routeFor(zoneX, CART_SPOT);
    const length = Math.max(cartRoute.length, ...members.map((m) => m.route.length + m.lag));
    const timeline = new VisitTimeline({ length, speed: () => CREW_SPEED, minWorkMs: SWEEP_MS[mode] });
    const visit = this.blank(`crew:${zoneId}`, 'crew', zoneId, zoneX, mode, timeline);
    visit.handoff = handoff;
    visit.members.push(...members);
    visit.vehicle = createCart();
    visit.vehicleRoute = cartRoute;
    visit.group.add(visit.vehicle);
    for (const m of members) visit.group.add(m.figure.group, m.pawn);
    return visit;
  }

  private blank(
    key: string,
    kind: VisitKind,
    zoneId: string,
    zoneX: number,
    mode: SweepMode,
    timeline: VisitTimeline,
  ): Visit {
    return {
      key,
      kind,
      zoneId,
      zoneX,
      mode,
      handoff: false,
      group: new THREE.Group(),
      members: [],
      vehicle: null,
      vehicleRoute: null,
      driving: false,
      timeline,
      lastTimeMs: null,
    };
  }

  private member(role: VisibleRole, route: Route, lag: number, spot: Vec2): Member {
    return {
      figure: new AgentFigure(role),
      pawn: createPawn(ROLE_COLORS[role]),
      route,
      lag,
      spot,
    };
  }

  /** The zone moved or the road changed length: rebuild routes and keep the visitor's progress. */
  private reroute(visit: Visit): void {
    for (const m of visit.members) m.route = this.routeFor(visit.zoneX, m.spot);
    if (visit.kind === 'crew') {
      visit.vehicleRoute = this.routeFor(visit.zoneX, CART_SPOT);
      const length = Math.max(
        visit.vehicleRoute.length,
        ...visit.members.map((m) => m.route.length + m.lag),
      );
      visit.timeline.setLength(length);
    } else {
      visit.vehicleRoute = visit.kind === 'chief' ? visit.members[0].route : null;
      visit.timeline.setLength(visit.members[0].route.length);
    }
  }

  private pose(visit: Visit, timeMs: number): void {
    const phase = visit.timeline.phase;
    const parts = visibleParts(this.detail, phase);
    const leaving = phase === 'leaving';
    const s = visit.timeline.s;

    if (visit.kind === 'crew') {
      const cart = visit.vehicle!;
      this.placeOn(cart, visit.vehicleRoute!, s, leaving);
      cart.visible = parts.props;
      visit.members.forEach((m, i) => {
        const d = Math.min(Math.max(s - m.lag, 0), m.route.length);
        const arrived = d >= m.route.length;
        const p = pointAt(m.route, d);
        const sweeping = phase === 'working' && arrived;
        const moving = d > 0 && !arrived;
        const sway = sweeping ? 0.25 * Math.sin(timeMs / 280 + i * 2) : 0;
        m.figure.carryClipboard = visit.handoff && i === 1 && sweeping;
        m.figure.place(p.x + sway, p.z, arrived ? Math.PI : p.heading + (leaving ? Math.PI : 0));
        m.figure.animate(timeMs, sweeping ? 'working' : 'walking', moving);
        m.pawn.position.set(p.x, 0, p.z);
        this.show(m, parts);
      });
      return;
    }

    const m = visit.members[0];
    const parkS = m.route.cumulative[PARK_INDEX];
    const arrived = s >= m.route.length;
    const p = pointAt(m.route, s);
    if (visit.kind === 'chief') {
      const kart = visit.vehicle!;
      const driving = s < parkS;
      this.placeOn(kart, m.route, Math.min(s, parkS), leaving);
      kart.visible = parts.props;
      if (driving !== visit.driving || m.figure.group.parent === null) {
        visit.driving = driving;
        (driving ? kart : visit.group).add(m.figure.group);
      }
      if (driving) {
        m.figure.group.position.set(0, 0.28, -0.5);
        m.figure.group.rotation.y = 0;
        m.figure.animate(timeMs, 'idle', false);
        m.figure.leftArm.rotation.x = -1.2;
        m.figure.rightArm.rotation.x = -1.2;
        m.pawn.position.copy(kart.position);
        this.show(m, parts);
        return;
      }
    }
    const working = phase === 'working' && arrived;
    m.figure.place(p.x, p.z, working ? Math.PI : p.heading + (leaving ? Math.PI : 0));
    m.figure.animate(timeMs, working ? 'working' : 'walking', !working);
    m.pawn.position.set(p.x, 0, p.z);
    this.show(m, parts);
  }

  private show(m: Member, parts: { pawn: boolean; figures: boolean }): void {
    m.figure.group.visible = parts.figures;
    m.pawn.visible = parts.pawn;
  }

  /** Put a vehicle `s` along a route, nose first (tail first when backing out). */
  private placeOn(vehicle: THREE.Group, route: Route, s: number, leaving: boolean): void {
    const p = pointAt(route, s);
    vehicle.position.set(p.x, 0, p.z);
    vehicle.rotation.y = p.heading + (leaving ? Math.PI : 0);
  }
}
