/**
 * Greybox HQ: a roofless two-storey cutaway block. Near walls (south and east)
 * are cut to 1 m, far walls stand full height, and the upper floor sits 3 m up.
 * Shapes only, shared geometry and palette materials, nothing to free.
 */
import * as THREE from 'three';
import type { Factory, Usage } from '@world/types';
import { balerRunning, ceoState, gaugeState, type CeoState } from '../hq-state';
import { greyboxMaterials as M } from './palette';
import { geo as shared, piece, type Vec3 } from './shapes';

const STOREY = 3;
const WIDTH = 14;
const DEPTH = 10;
const CUT = 1;
const WALL = 0.3;
const SLAB = 0.2;
const TANK_HEIGHT = 4;
const PLATE_TOP = 2;
const PLATE_BOTTOM = 0.8;
/** Plate strokes (down and back up) per second while compressing. */
const STROKES_PER_SECOND = 1;
const STEPS = 6;

const geo = {
  ...shared,
  plane: new THREE.PlaneGeometry(1, 1),
  ring: new THREE.CylinderGeometry(0.5, 0.5, 1, 24, 1, true),
};

function group(name: string, position: Vec3, ...children: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(...position);
  g.add(...children);
  return g;
}

/** The four walls of one storey: far walls (north, west) full height, near walls (south, east) cut to 1 m. */
function walls(storey: number): THREE.Mesh[] {
  const hw = WIDTH / 2;
  const hd = DEPTH / 2;
  const sides: { side: string; height: number; size: [number, number]; at: [number, number] }[] = [
    { side: 'north', height: STOREY, size: [WIDTH, WALL], at: [0, -hd] },
    { side: 'west', height: STOREY, size: [WALL, DEPTH], at: [-hw, 0] },
    { side: 'south', height: CUT, size: [WIDTH, WALL], at: [0, hd] },
    { side: 'east', height: CUT, size: [WALL, DEPTH], at: [hw, 0] },
  ];
  const base = storey * STOREY + SLAB / 2;
  return sides.flatMap(({ side, height, size: [w, d], at: [x, z] }) => [
    piece(
      `hq.wall-${storey}.${side}`,
      geo.box,
      M.wall,
      [w, height - 0.05, d],
      [x, base + (height - 0.05) / 2, z],
    ),
    piece(
      `hq.wall-${storey}.${side}.top`,
      geo.box,
      M.wallCutTop,
      [w, 0.05, d],
      [x, base + height - 0.025, z],
    ),
  ]);
}

/** What the world needs from an HQ mesh, whichever style built it. */
export interface HqControl {
  setUsage(usage: Usage | null): void;
  setFactories(factories: readonly Factory[]): void;
  setProxyHealthy(healthy: boolean): void;
  ringPhone(): void;
  readonly ceoState: CeoState;
  readonly balerRunning: boolean;
  readonly group: THREE.Group;
  tick(dtSeconds: number): void;
  dispose(): void;
}

export class GreyboxHq implements HqControl {
  readonly group = new THREE.Group();
  readonly floor0 = piece('hq.floor-0', geo.box, M.floor, [WIDTH, SLAB, DEPTH], [0, 0, 0]);
  readonly floor1 = piece('hq.floor-1', geo.box, M.floor, [WIDTH, SLAB, DEPTH], [0, STOREY, 0]);
  private readonly fill: THREE.Mesh;
  private readonly marker: THREE.Mesh;
  private readonly plate: THREE.Mesh;
  private usage: Usage | null = null;
  private factories: readonly Factory[] = [];
  private proxyHealthy = true;
  private ringLeft = 0;
  private strokes = 0;

  constructor() {
    this.group.name = 'hq';
    const hw = WIDTH / 2;
    const hd = DEPTH / 2;

    // Ground floor: the board on the far wall, the garage bay in the west, the baler in the east.
    const board = piece(
      'hq.board',
      geo.plane,
      M.wallCutTop,
      [3, 1.2, 1],
      [-1, 1.6, -hd + WALL / 2 + 0.02],
    );
    const garage = group(
      'hq.garage',
      [-hw + 3, 0, 0.5],
      piece('hq.garage.bay', geo.box, M.ground, [5.4, 0.05, 7], [0, 0.12, 0]),
      piece('hq.garage.kart-spot', geo.box, M.furniture, [1.6, 0.04, 2.4], [-1.2, 0.17, 1.5]),
      piece('hq.garage.bench', geo.box, M.furniture, [3, 0.5, 0.8], [0.5, 0.35, -2.8]),
    );
    this.plate = piece('hq.baler.plate', geo.box, M.wall, [1.6, 0.2, 1.6], [0, PLATE_TOP, 0]);
    const baler = group(
      'hq.baler',
      [hw - 2.5, 0, 0],
      piece('hq.baler.body', geo.box, M.furniture, [2, 0.8, 2], [0, 0.5, 0]),
      this.plate,
    );
    this.group.add(this.floor0, board, garage, baler, ...walls(0));

    // Upper floor: a slab on box pillars, stacked-box stairs up to it, and the CEO's office.
    const pillars = group(
      'hq.pillars',
      [0, 0, 0],
      ...[-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) =>
          piece(
            `hq.pillar-${sx < 0 ? 'w' : 'e'}${sz < 0 ? 'n' : 's'}`,
            geo.box,
            M.wall,
            [0.4, STOREY - SLAB, 0.4],
            [sx * (hw - 0.6), STOREY / 2, sz * (hd - 0.6)],
          ),
        ),
      ),
    );
    const rise = STOREY / STEPS;
    const stairs = group(
      'hq.stairs',
      [-1, 0, 0],
      ...Array.from({ length: STEPS }, (_, i) =>
        piece(
          `hq.stairs.step-${i}`,
          geo.box,
          M.furniture,
          [1.4, rise * (i + 1), 0.7],
          [0, (rise * (i + 1)) / 2, -1.5 + i * 0.7],
        ),
      ),
    );
    const office = group(
      'hq.ceo-office',
      [hw - 3.5, STOREY, -1],
      piece('hq.ceo-office.desk', geo.box, M.furniture, [2.4, 0.8, 1.1], [0, 0.5, 0]),
      piece('hq.ceo-office.ceo-spot', geo.box, M.wallCutTop, [0.8, 0.04, 0.8], [0, 0.12, 1.4]),
    );
    this.group.add(this.floor1, pillars, stairs, office, ...walls(1));

    // Fuel gauge: a tank on the outside of the east wall; the fill and the limit ring follow usage.
    const tank = piece(
      'hq.fuel-gauge.tank',
      geo.cylinder,
      M.wall,
      [1.2, TANK_HEIGHT, 1.2],
      [0, TANK_HEIGHT / 2, 0],
    );
    this.fill = piece(
      'hq.fuel-gauge.fill',
      geo.cylinder,
      M.gaugeGreen,
      [1.3, 0.01, 1.3],
      [0, 0.005, 0],
    );
    this.marker = piece('hq.fuel-gauge.limit', geo.ring, M.wallCutTop, [1.5, 0.08, 1.5], [0, 0, 0]);
    this.marker.visible = false;
    this.group.add(group('hq.fuel-gauge', [hw + 1.2, 0, 0], tank, this.fill, this.marker));
    this.refresh();
  }

  setUsage(usage: Usage | null): void {
    this.usage = usage;
    this.refresh();
  }

  setFactories(factories: readonly Factory[]): void {
    this.factories = factories;
  }

  setProxyHealthy(healthy: boolean): void {
    this.proxyHealthy = healthy;
  }

  ringPhone(): void {
    this.ringLeft = 6;
  }

  get ceoState(): CeoState {
    return ceoState(this.usage, this.factories, this.ringLeft > 0);
  }

  get balerRunning(): boolean {
    return balerRunning(this.proxyHealthy, this.usage);
  }

  /** The limit is reached: the gauge is red or the factories wait on the CEO. */
  get limitReached(): boolean {
    return this.usage !== null && (this.usage.awaitingCEO || gaugeState(this.usage) === 'red');
  }

  /** Move the baler plate (only while compressing) and run down the ring timer. */
  tick(dtSeconds: number): void {
    this.ringLeft = Math.max(0, this.ringLeft - dtSeconds);
    if (!this.balerRunning) return;
    this.strokes = (this.strokes + dtSeconds * STROKES_PER_SECOND) % 1;
    // Down over the first half of a stroke, back up over the second.
    const depth = this.strokes < 0.5 ? this.strokes * 2 : (1 - this.strokes) * 2;
    this.plate.position.y = PLATE_TOP - (PLATE_TOP - PLATE_BOTTOM) * depth;
  }

  /** The HQ's root, as slots hand it out. */
  get object(): THREE.Group {
    return this.group;
  }

  /** Shared geometry and materials stay; only the scene graph is detached. */
  dispose(): void {
    this.group.removeFromParent();
  }

  private refresh(): void {
    const usage = this.usage;
    const clamp = (n: number): number => Math.min(Math.max(n, 0), 1);
    const height = Math.max(clamp(usage?.weeklyFraction ?? 0) * TANK_HEIGHT, 0.01);
    this.fill.scale.y = height;
    this.fill.position.y = height / 2;
    this.fill.material = { green: M.gaugeGreen, amber: M.gaugeAmber, red: M.gaugeRed }[
      gaugeState(usage)
    ];
    this.marker.visible = usage !== null;
    this.marker.position.y = clamp(usage?.currentLimit ?? 0) * TANK_HEIGHT;
    const floors = this.limitReached ? M.dim : M.floor;
    this.floor0.material = floors;
    this.floor1.material = floors;
  }
}
