/**
 * Greybox warehouse and plane. Boxes on shared geometry and palette materials, so nothing is freed
 * per asset. Crates are built once, up to the cap, and shown or hidden to follow the count.
 */
import * as THREE from 'three';
import { CRATE_CAP, formatClock, type Countdown } from '../flights';
import { GE } from '../palette';
import { createSignBoard } from './sign';
import { tagEntity } from '../entities';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

/** What the warehouse slot's `update` reads. */
export interface WarehouseState {
  crates: number;
  overflow: number;
}

/** What the plane slot's `update` reads. */
export interface PlaneState {
  planeCrates: number;
  grounded: boolean;
}

export interface AirfieldAsset {
  object: THREE.Group;
  update(state: unknown): void;
  dispose(): void;
}

function group(name: string, parts: THREE.Object3D[]): THREE.Group {
  const object = new THREE.Group();
  object.name = name;
  object.add(...parts);
  return object;
}

function show(parts: readonly THREE.Object3D[], count: number): void {
  parts.forEach((p, i) => (p.visible = i < count));
}

/** A long box shed, open at the front (+z), with a crate per ticket and a sign for the overflow. */
export function buildGreyboxWarehouse(): AirfieldAsset {
  const crates: THREE.Mesh[] = [];
  for (let i = 0; i < CRATE_CAP; i++) {
    const crate = piece(
      `warehouse.crate-${i}`,
      geo.box,
      M.furniture,
      [1, 1, 1],
      [-3.5 + (i % 6) * 1.4, 0.5, -1.5 + Math.floor(i / 6) * 1.6],
    );
    tagEntity(crate, 'crate').visible = false;
    crates.push(crate);
  }
  const sign = tagEntity(
    piece('warehouse.sign', geo.box, M.needsYou, [1.2, 0.8, 0.1], [4, 2, 3.6]),
    'marker.warehouse-overflow',
  );
  sign.visible = false;
  const object = group('warehouse', [
    piece('warehouse.floor', geo.box, M.floor, [10, 0.1, 6], [0, 0.05, 0]),
    piece('warehouse.back', geo.box, M.wall, [10, 3, 0.3], [0, 1.5, -2.85]),
    piece('warehouse.side-left', geo.box, M.wall, [0.3, 3, 6], [-4.85, 1.5, 0]),
    piece('warehouse.side-right', geo.box, M.wall, [0.3, 3, 6], [4.85, 1.5, 0]),
    piece('warehouse.roof', geo.box, M.wallTop, [10.4, 0.3, 6.4], [0, 3.15, 0]),
    piece('warehouse.post', geo.cylinder, M.furniture, [0.1, 2, 0.1], [4, 1, 3.6]),
    sign,
    ...crates,
  ]);
  return {
    object,
    update: (state) => {
      const { crates: n = 0, overflow = 0 } = (state ?? {}) as Partial<WarehouseState>;
      show(crates, n);
      sign.visible = overflow > 0;
    },
    dispose: () => object.removeFromParent(),
  };
}

/** A flat strip on the ground, 6 m by 44 m, long side along z. */
export function buildGreyboxStrip(): THREE.Mesh {
  return tagEntity(piece('airstrip', geo.box, M.road, [6, 0.1, 44], [0, 0.05, 0]), 'airstrip');
}

/** Fuselage box, wing box and tail fin; faces +z. A red sign stands on it while grounded. */
export function buildGreyboxPlane(): AirfieldAsset {
  const crates: THREE.Mesh[] = [];
  for (let i = 0; i < CRATE_CAP; i++) {
    const crate = piece(
      `vehicle.plane.crate-${i}`,
      geo.box,
      M.furniture,
      [0.5, 0.5, 0.5],
      [(i % 2) * 0.6 - 0.3, 2.45, -2.5 + Math.floor(i / 2) * 0.9],
    );
    tagEntity(crate, 'crate').visible = false;
    crates.push(crate);
  }
  const sign = tagEntity(
    piece('vehicle.plane.sign', geo.box, M.gaugeRed, [1.6, 0.9, 0.1], [0, 3.6, 0.5]),
    'marker.plane-grounded',
  );
  sign.visible = false;
  const object = group('vehicle.plane', [
    piece('vehicle.plane.fuselage', geo.box, M.wall, [1.4, 1.4, 7], [0, 1.5, 0]),
    piece('vehicle.plane.wing', geo.box, M.furniture, [9, 0.2, 1.8], [0, 1.6, 0.5]),
    piece('vehicle.plane.tail', geo.box, M.furniture, [0.2, 1.6, 1.2], [0, 2.8, -3]),
    piece('vehicle.plane.tail-wing', geo.box, M.furniture, [3, 0.15, 0.8], [0, 1.9, -3]),
    sign,
    ...crates,
  ]);
  return {
    object,
    update: (state) => {
      const { planeCrates = 0, grounded = false } = (state ?? {}) as Partial<PlaneState>;
      show(crates, planeCrates);
      sign.visible = grounded;
    },
    dispose: () => object.removeFromParent(),
  };
}

/** The plain grey plate at the airstrip: "mm:ss | n crates". Redrawn only when the text changes. */
export interface CountdownLabel {
  readonly object: THREE.Mesh;
  /** Show the countdown, or hide the plate when no departure is known. */
  set(countdown: Countdown | null): void;
  dispose(): void;
}

export function buildGreyboxCountdown(): CountdownLabel {
  const board = createSignBoard('airstrip.countdown', [new THREE.Vector3(0, 0, 0)], 6);
  tagEntity(board.object, 'marker.countdown').visible = false;
  return {
    object: board.object,
    set(countdown) {
      board.object.visible = countdown !== null;
      if (!countdown) return;
      const crates = `${countdown.pending} ${countdown.pending === 1 ? 'crate' : 'crates'}`;
      board.set(0, { kind: 'idle', text: `${formatClock(countdown.seconds)} | ${crates}`, stateColor: GE.inkSoft });
    },
    dispose: () => board.dispose(),
  };
}

/** The amber "SKIPPED" board above the countdown: the last flight had nothing to carry. */
export interface SkippedMarker {
  readonly object: THREE.Mesh;
  set(skipped: boolean): void;
  dispose(): void;
}

export function buildGreyboxSkipped(): SkippedMarker {
  const board = createSignBoard('airstrip.skipped', [new THREE.Vector3(0, 0, 0)], 6);
  tagEntity(board.object, 'marker.flight-skipped').visible = false;
  board.set(0, { kind: 'idle', text: 'SKIPPED | no crates', stateColor: GE.ochre });
  return {
    object: board.object,
    set(skipped) {
      board.object.visible = skipped;
    },
    dispose: () => board.dispose(),
  };
}
