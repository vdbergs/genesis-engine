/**
 * Asset slots: named builders for the world's pieces, per style. Final art
 * replaces the greybox through these slots without touching the world logic.
 */
import * as THREE from 'three';
import type { Factory } from '@world/types';
import { defaultCanvas, FactoryMesh, HQMesh, type CanvasFactory } from '../meshes';
import { createFactoryShell } from '../greybox/factory';
import { greyboxMaterials as M } from '../greybox/palette';
import { DEFAULT_STYLE, parseStyle, type AssetStyle } from './style';

export { DEFAULT_STYLE, parseStyle, type AssetStyle };

export const SLOT_NAMES = [
  'hq',
  'factory',
  'figure',
  'vehicle.go-kart',
  'vehicle.truck',
  'prop.tree',
  'prop.lamp',
] as const;
export type SlotName = (typeof SLOT_NAMES)[number];

export interface BuiltAsset {
  object: THREE.Object3D;
  update?(state: unknown, timeMs: number): void;
  dispose(): void;
}

export interface SlotOptions {
  factory?: Factory;
  createCanvas?: CanvasFactory;
}

export type SlotBuilder<T extends BuiltAsset = BuiltAsset> = (options: SlotOptions) => T;

/** The HQ and factory slots also hand back their mesh for the world's setters (usage, selection). */
export interface HqAsset extends BuiltAsset {
  mesh: HQMesh;
  update(state: unknown, timeMs: number): void;
}
export interface FactoryAsset extends BuiltAsset {
  mesh: FactoryMesh;
  update(state: unknown, timeMs: number): void;
}

const painterlyHq: SlotBuilder<HqAsset> = () => {
  const mesh = new HQMesh();
  let lastTime: number | null = null;
  return {
    object: mesh.group,
    mesh,
    // HQ eases by elapsed seconds, capped so a stalled tab does not jump.
    update: (_state, timeMs) => {
      const dt = lastTime === null ? 0 : Math.min((timeMs - lastTime) / 1000, 0.1);
      lastTime = timeMs;
      mesh.tick(dt);
    },
    dispose: () => mesh.dispose(),
  };
};

const painterlyFactory: SlotBuilder<FactoryAsset> = ({ factory, createCanvas }) => {
  if (!factory) throw new Error('the factory slot needs a factory');
  const mesh = new FactoryMesh(factory, createCanvas ?? defaultCanvas);
  return {
    object: mesh.group,
    mesh,
    update: (_state, timeMs) => mesh.tick(timeMs),
    dispose: () => mesh.dispose(),
  };
};

const greyboxFactory: SlotBuilder<FactoryAsset> = ({ factory, createCanvas }) => {
  if (!factory) throw new Error('the factory slot needs a factory');
  const mesh = new FactoryMesh(factory, createCanvas ?? defaultCanvas, createFactoryShell(factory));
  return {
    object: mesh.group,
    mesh,
    update: (_state, timeMs) => mesh.tick(timeMs),
    dispose: () => mesh.dispose(),
  };
};

// Shared greybox geometry and palette materials: assets own nothing, so there is nothing to free.
const geo = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(0.5, 16, 12),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
  cone: new THREE.ConeGeometry(0.5, 1, 16),
};

type Vec3 = [number, number, number];

function piece(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  size: Vec3,
  position: Vec3,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.scale.set(...size);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function shapes(name: string, parts: THREE.Mesh[]): BuiltAsset {
  const object = new THREE.Group();
  object.name = name;
  object.add(...parts);
  return { object, dispose: () => object.removeFromParent() };
}

/** Four wheels (cylinders turned onto their side) at the corners. */
function wheels(prefix: string, x: number, z: number, size: Vec3, y: number): THREE.Mesh[] {
  return [-x, x].flatMap((wx) =>
    [-z, z].map((wz) => {
      const wheel = piece(
        `${prefix}.wheel-${wx < 0 ? 'l' : 'r'}${wz < 0 ? 'b' : 'f'}`,
        geo.cylinder,
        M.wall,
        size,
        [wx, y, wz],
      );
      wheel.rotation.z = Math.PI / 2;
      return wheel;
    }),
  );
}

// A person is 1.8 m: body 1.4 m plus a 0.4 m head.
const greyboxFigure: SlotBuilder = () =>
  shapes('figure', [
    piece('figure.body', geo.cylinder, M.figure, [0.5, 1.4, 0.5], [0, 0.7, 0]),
    piece('figure.head', geo.sphere, M.figure, [0.4, 0.4, 0.4], [0, 1.6, 0]),
  ]);

const greyboxGoKart: SlotBuilder = () =>
  shapes('vehicle.go-kart', [
    piece('vehicle.go-kart.body', geo.box, M.furniture, [1.2, 0.3, 2], [0, 0.35, 0]),
    ...wheels('vehicle.go-kart', 0.6, 0.7, [0.4, 0.2, 0.4], 0.2),
  ]);

const greyboxTruck: SlotBuilder = () =>
  shapes('vehicle.truck', [
    piece('vehicle.truck.cab', geo.box, M.furniture, [2, 1.8, 1.6], [0, 1.2, 1.8]),
    piece('vehicle.truck.bed', geo.box, M.wall, [2.2, 1.6, 3.6], [0, 1.1, -1]),
    ...wheels('vehicle.truck', 1, 1.8, [0.7, 0.4, 0.7], 0.35),
  ]);

const greyboxTree: SlotBuilder = () =>
  shapes('prop.tree', [
    piece('prop.tree.trunk', geo.cylinder, M.furniture, [0.4, 2, 0.4], [0, 1, 0]),
    piece('prop.tree.crown', geo.cone, M.wall, [2.4, 3.5, 2.4], [0, 3.75, 0]),
  ]);

const greyboxLamp: SlotBuilder = () =>
  shapes('prop.lamp', [
    piece('prop.lamp.post', geo.cylinder, M.furniture, [0.15, 3, 0.15], [0, 1.5, 0]),
    piece('prop.lamp.head', geo.sphere, M.wallCutTop, [0.5, 0.5, 0.5], [0, 3.2, 0]),
  ]);

/** Slots with painterly art. The rest have none yet, so painterly shows their greybox shapes. */
const painterly: Partial<Record<SlotName, SlotBuilder>> = {
  hq: painterlyHq,
  factory: painterlyFactory,
};

/** Slots with a greybox builder; the rest (hq for now) fall back to the painterly one. */
const greybox: Partial<Record<SlotName, SlotBuilder>> = {
  factory: greyboxFactory,
  figure: greyboxFigure,
  'vehicle.go-kart': greyboxGoKart,
  'vehicle.truck': greyboxTruck,
  'prop.tree': greyboxTree,
  'prop.lamp': greyboxLamp,
};

/** The builder for `slot` in `style`, falling back to the other style's builder. */
export function getSlot(slot: SlotName, style: AssetStyle): SlotBuilder {
  const [own, other] = style === 'greybox' ? [greybox, painterly] : [painterly, greybox];
  const builder = own[slot] ?? other[slot];
  if (!builder) throw new Error(`no builder for slot ${slot}`);
  return builder;
}

export const buildHq = (style: AssetStyle): HqAsset => getSlot('hq', style)({}) as HqAsset;
export const buildFactory = (
  style: AssetStyle,
  factory: Factory,
  createCanvas?: CanvasFactory,
): FactoryAsset => getSlot('factory', style)({ factory, createCanvas }) as FactoryAsset;
