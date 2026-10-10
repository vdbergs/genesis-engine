/**
 * Greybox HQ: a roofless two-storey cutaway block. Near walls (south and east)
 * are cut to 1 m, far walls stand full height, and the upper floor sits 3 m up.
 * Shapes only, shared geometry and palette materials, nothing to free.
 */
import * as THREE from 'three';
import type { Factory, Usage } from '@world/types';
import { balerRunning, ceoState, gaugeState, type CeoState } from '../hq-state';
import { tagEntity } from '../entities';
import { downtimeMs, formatDowntime } from '../headroom-down';
import { hqSignState, type SignState } from '../sign-state';
import { greyboxMaterials as M } from './palette';
import { createSignBoard } from './sign';
import { HeldLaneMesh } from './held-lane';
import type { HeldTicket } from '../held-lane';
import { geo as shared, piece, type Vec3 } from './shapes';

const LABEL_W = 320;
const LABEL_H = 64;

/** A flat white-on-red text sprite; without a DOM (tests) it has no texture. */
function textSprite(text: string): THREE.Sprite {
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  let map: THREE.CanvasTexture | null = null;
  if (canvas) {
    canvas.width = LABEL_W;
    canvas.height = LABEL_H;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#c0392b';
      ctx.fillRect(0, 0, LABEL_W, LABEL_H);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 32px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, LABEL_W / 2, LABEL_H / 2);
    }
    map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
  sprite.name = `label.${text}`;
  sprite.scale.set(6, (6 * LABEL_H) / LABEL_W, 1);
  sprite.renderOrder = 10;
  return sprite;
}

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

interface Region {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

const GROUND: Region = { x0: -WIDTH / 2, x1: WIDTH / 2, z0: -DEPTH / 2, z1: DEPTH / 2 };
/** The upper floor is a mezzanine over the north-east corner, so the ground floor stays visible from above. */
const MEZZANINE: Region = { x0: 2.5, x1: WIDTH / 2, z0: -DEPTH / 2, z1: -0.5 };
const GROUND_TOP = SLAB / 2;
const SLAB_TOP = STOREY + SLAB / 2;

/**
 * The walls of one storey over a region: far walls (north, west) full height, near walls
 * (south, east) cut to 1 m. They stand on a slab top and end level with the next slab's top.
 */
function walls(storey: number, region: Region, omit: readonly string[] = []): THREE.Mesh[] {
  const { x0, x1, z0, z1 } = region;
  const w = x1 - x0;
  const d = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const sides: { side: string; height: number; size: [number, number]; at: [number, number] }[] = [
    { side: 'north', height: STOREY, size: [w, WALL], at: [cx, z0] },
    { side: 'west', height: STOREY, size: [WALL, d], at: [x0, cz] },
    { side: 'south', height: CUT, size: [w, WALL], at: [cx, z1] },
    { side: 'east', height: CUT, size: [WALL, d], at: [x1, cz] },
  ];
  const base = storey * STOREY + SLAB / 2;
  return sides
    .filter(({ side }) => !omit.includes(side))
    .flatMap(({ side, height, size: [sw, sd], at: [x, z] }) => [
      piece(
        `hq.wall-${storey}.${side}`,
        geo.box,
        M.wall,
        [sw, height - 0.05, sd],
        [x, base + (height - 0.05) / 2, z],
      ),
      piece(
        `hq.wall-${storey}.${side}.top`,
        geo.box,
        M.wallCutTop,
        [sw, 0.05, sd],
        [x, base + height - 0.025, z],
      ),
    ]);
}

/** What the world needs from an HQ mesh, whichever style built it. */
export interface HqControl {
  setUsage(usage: Usage | null): void;
  setFactories(factories: readonly Factory[]): void;
  setProxyHealthy(healthy: boolean): void;
  /** Drain mode: show the gate shut. Optional: a style without a gate ignores it. */
  setGateClosed?(closed: boolean): void;
  /** Lunch break: the HQ sign says "Out for lunch". Optional like the gate. */
  setLunch?(on: boolean): void;
  /** Tickets held at the gate by the file-overlap scheduler, as grey cars in a waiting lane. Optional. */
  setHeld?(held: readonly HeldTicket[]): void;
  /** Headroom outage: show the beacon with the downtime so far at `nowMs`; `since` null hides it. Optional like the gate. */
  setHeadroomDown?(since: number | null, nowMs: number): void;
  /** A restart is due: show the sign with the waiting commit count; null hides it. Optional like the gate. */
  setRestartDue?(count: number | null): void;
  ringPhone(): void;
  readonly ceoState: CeoState;
  readonly balerRunning: boolean;
  readonly group: THREE.Group;
  tick(dtSeconds: number): void;
  dispose(): void;
}

export class GreyboxHq implements HqControl {
  readonly group = new THREE.Group();
  readonly heldLane = new HeldLaneMesh();
  readonly floor0 = piece('hq.floor-0', geo.box, M.floor, [WIDTH, SLAB, DEPTH], [0, 0, 0]);
  readonly floor1 = piece(
    'hq.floor-1',
    geo.box,
    M.floor,
    [MEZZANINE.x1 - MEZZANINE.x0, SLAB, MEZZANINE.z1 - MEZZANINE.z0],
    [(MEZZANINE.x0 + MEZZANINE.x1) / 2, STOREY, (MEZZANINE.z0 + MEZZANINE.z1) / 2],
  );
  private readonly fill: THREE.Mesh;
  private readonly marker: THREE.Mesh;
  private readonly plate: THREE.Mesh;
  private readonly signs = createSignBoard('sign.hq', [
    new THREE.Vector3(3, 1.8, -DEPTH / 2 + WALL / 2 + 0.02),
  ]);
  /** The closed-gate boom barrier across the road out of HQ; shown only during a drain. */
  readonly gateBarrier = new THREE.Group();
  /** The Headroom-down beacon over HQ: a red tower and a label with the running downtime; shown only during an outage. */
  readonly headroomBeacon = new THREE.Group();
  private beaconLabel: THREE.Sprite | null = null;
  private beaconText = '';
  /** The restart-due sign beside the entrance: shown only while a restart is due, labelled with the waiting commits. */
  readonly restartSign = new THREE.Group();
  private restartLabel: THREE.Sprite | null = null;
  private restartText = '';
  private usage: Usage | null = null;
  private factories: readonly Factory[] = [];
  private lunch = false;
  private proxyHealthy = true;
  private ringLeft = 0;
  private strokes = 0;

  constructor() {
    this.group.name = 'hq';
    const hw = WIDTH / 2;
    const hd = DEPTH / 2;

    // Ground floor: the board on the far wall, the garage bay in the west, the baler south of the mezzanine.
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
      [3, 0, 2.5],
      piece('hq.baler.body', geo.box, M.furniture, [2, 0.8, 2], [0, 0.5, 0]),
      this.plate,
    );
    this.group.add(this.floor0, board, garage, baler, ...walls(0, GROUND));

    // Upper floor: a mezzanine slab on box pillars, stacked-box stairs up to its open west edge, and the CEO's office.
    const { x0, x1, z0, z1 } = MEZZANINE;
    const pillars = group(
      'hq.pillars',
      [0, 0, 0],
      ...[x0 + 0.2, x1 - 0.5].flatMap((x, i) =>
        [z0 + 0.5, z1 - 0.3].map((z, j) =>
          piece(
            `hq.pillar-${i}${j}`,
            geo.box,
            M.wall,
            [0.4, STOREY - SLAB, 0.4],
            [x, GROUND_TOP + (STOREY - SLAB) / 2, z],
          ),
        ),
      ),
    );
    // Six steps climb east from the ground floor; the top step is level with the slab top, not inside it.
    const run = 0.7;
    const rise = (SLAB_TOP - GROUND_TOP) / STEPS;
    const stairs = group(
      'hq.stairs',
      [x0 - STEPS * run, 0, (z0 + z1) / 2],
      ...Array.from({ length: STEPS }, (_, i) =>
        piece(
          `hq.stairs.step-${i}`,
          geo.box,
          M.furniture,
          [run, rise * (i + 1), 1.4],
          [run * (i + 0.5), GROUND_TOP + (rise * (i + 1)) / 2, 0],
        ),
      ),
    );
    const office = group(
      'hq.ceo-office',
      [(x0 + x1) / 2, SLAB_TOP, z0 + 1.2],
      piece('hq.ceo-office.desk', geo.box, M.furniture, [2.4, 0.8, 1.1], [0, 0.4, 0]),
      piece('hq.ceo-office.ceo-spot', geo.box, M.wallCutTop, [0.8, 0.04, 0.8], [0, 0.02, 1.4]),
    );
    this.group.add(this.floor1, pillars, stairs, office, ...walls(1, MEZZANINE, ['west']));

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
    this.marker = tagEntity(
      piece('hq.fuel-gauge.limit', geo.ring, M.wallCutTop, [1.5, 0.08, 1.5], [0, 0, 0]),
      'marker.fuel-limit',
    );
    this.marker.visible = false;
    // The drain gate's boom barrier, across the road out of HQ.
    this.gateBarrier.name = 'hq.drain-gate';
    tagEntity(this.gateBarrier, 'marker.drain-gate');
    const STRIPES = 6;
    const span = 5;
    for (let i = 0; i < STRIPES; i++) {
      this.gateBarrier.add(
        piece(
          `hq.drain-gate.stripe-${i}`,
          geo.box,
          i % 2 === 0 ? M.gaugeRed : M.gaugeAmber,
          [span / STRIPES, 0.4, 0.2],
          [-span / 2 + (i + 0.5) * (span / STRIPES), 1.1, 0],
        ),
      );
    }
    for (const side of [-1, 1]) {
      this.gateBarrier.add(piece(`hq.drain-gate.post-${side}`, geo.box, M.wallTop, [0.3, 1.6, 0.3], [side * (span / 2 + 0.15), 0.8, 0]));
    }
    this.gateBarrier.position.set(0, 0, DEPTH / 2 + 1);
    this.gateBarrier.visible = false;
    this.group.add(this.gateBarrier);
    // The waiting lane beside the gate, for tickets held back by the file-overlap scheduler.
    this.heldLane.group.position.set(WIDTH / 2 - 3, 0, DEPTH / 2 + 3);
    this.group.add(this.heldLane.group);
    // The Headroom-down beacon: a tall red tower with a wide cap, well above the roofline.
    this.headroomBeacon.name = 'hq.headroom-down';
    tagEntity(this.headroomBeacon, 'marker.headroom-down');
    this.headroomBeacon.add(
      piece('hq.headroom-down.tower', geo.box, M.gaugeRed, [0.6, 3, 0.6], [0, STOREY + 1.5, 0]),
      piece('hq.headroom-down.cap', geo.box, M.gaugeRed, [2.4, 0.6, 2.4], [0, STOREY + 3.3, 0]),
    );
    this.headroomBeacon.visible = false;
    this.group.add(this.headroomBeacon);
    // The restart-due sign: a post and a wide grey board beside the entrance, on the side away from the gate barrier and the held lane.
    this.restartSign.name = 'hq.restart-due';
    tagEntity(this.restartSign, 'marker.restart-due');
    this.restartSign.add(
      piece('hq.restart-due.post', geo.box, M.wallTop, [0.2, 1.6, 0.2], [0, 0.8, 0]),
      piece('hq.restart-due.board', geo.box, M.wall, [2, 1, 0.2], [0, 2.1, 0]),
    );
    this.restartSign.position.set(-4.5, 0, DEPTH / 2 + 1);
    this.restartSign.visible = false;
    this.group.add(this.restartSign);
    // The status sign, on the far wall beside the board.
    this.signs.set(0, hqSignState([]));
    this.group.add(this.signs.object);
    this.group.add(group('hq.fuel-gauge', [hw + 1.2, 0, 0], tank, this.fill, this.marker));
    this.refresh();
  }

  setUsage(usage: Usage | null): void {
    this.usage = usage;
    this.refresh();
  }

  /** The HQ status sign's state. */
  get signState(): SignState | null {
    return this.signs.state(0);
  }

  setFactories(factories: readonly Factory[]): void {
    this.factories = factories;
    this.signs.set(0, hqSignState(factories, this.lunch));
  }

  /** The lunch break: the sign says "Out for lunch" until it ends. */
  setLunch(on: boolean): void {
    this.lunch = on;
    this.signs.set(0, hqSignState(this.factories, on));
  }

  setProxyHealthy(healthy: boolean): void {
    this.proxyHealthy = healthy;
  }

  setGateClosed(closed: boolean): void {
    this.gateBarrier.visible = closed;
  }

  setHeld(held: readonly HeldTicket[]): void {
    this.heldLane.setHeld(held);
  }

  /** The beacon's label text now, for QA; empty while Headroom is up. */
  get headroomText(): string {
    return this.headroomBeacon.visible ? this.beaconText : '';
  }

  setHeadroomDown(since: number | null, nowMs: number): void {
    this.headroomBeacon.visible = since !== null;
    if (since === null) return;
    const text = `Headroom down ${formatDowntime(downtimeMs(since, () => nowMs))}`;
    if (text === this.beaconText) return;
    this.beaconText = text;
    if (this.beaconLabel) {
      this.headroomBeacon.remove(this.beaconLabel);
      this.beaconLabel.material.map?.dispose();
      this.beaconLabel.material.dispose();
    }
    this.beaconLabel = textSprite(text);
    this.beaconLabel.position.set(0, STOREY + 5, 0);
    this.headroomBeacon.add(this.beaconLabel);
  }

  /** The restart-due sign's label now, for QA; empty while no restart is due. */
  get restartDueText(): string {
    return this.restartSign.visible ? this.restartText : '';
  }

  /** Show the restart-due sign with the number of waiting commits; `null` hides it. */
  setRestartDue(count: number | null): void {
    this.restartSign.visible = count !== null;
    if (count === null) return;
    const text = `${count} ${count === 1 ? 'commit' : 'commits'}`;
    if (text === this.restartText) return;
    this.restartText = text;
    if (this.restartLabel) {
      this.restartSign.remove(this.restartLabel);
      this.restartLabel.material.map?.dispose();
      this.restartLabel.material.dispose();
    }
    this.restartLabel = textSprite(text);
    this.restartLabel.position.set(0, 3.2, 0);
    this.restartSign.add(this.restartLabel);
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
    this.heldLane.update(dtSeconds * 1000);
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
    this.signs.dispose();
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
