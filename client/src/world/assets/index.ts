/**
 * Asset slots: named builders for the world's pieces, per style. Final art
 * replaces the greybox through these slots without touching the world logic.
 */
import * as THREE from 'three';
import type { Factory } from '@world/types';
import { defaultCanvas, FactoryMesh, type CanvasFactory } from '../meshes';
import { createFactoryShell } from '../greybox/factory';
import { createPainterlyFactory } from '../painterly/factory';
import { createPainterlyHq } from '../painterly/hq';
import { greyboxMaterials as M } from '../greybox/palette';
import { geo, piece } from '../greybox/shapes';
import {
  buildGreyboxFigure,
  buildGreyboxGoKart,
  buildGreyboxTruck,
  spinWheels,
  swingLegs,
  type FigureRole,
  type GreyboxVehicleParts,
} from '../greybox/figures';
import { buildGreyboxPlane, buildGreyboxWarehouse } from '../greybox/airfield';
import { GreyboxHq, type HqControl } from '../greybox/hq';
import { loadAsset } from './loader';
import { DEFAULT_STYLE, parseStyle, type AssetStyle } from './style';

export { DEFAULT_STYLE, parseStyle, type AssetStyle, type HqControl };

export const SLOT_NAMES = [
  'hq',
  'factory',
  'figure',
  'vehicle.go-kart',
  'vehicle.truck',
  'vehicle.plane',
  'warehouse',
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
  /** The figure slot's role; a worker when absent. */
  role?: FigureRole;
  /** The style the factory builds its people and vehicles in. */
  style?: AssetStyle;
  factory?: Factory;
  createCanvas?: CanvasFactory;
}

export type SlotBuilder<T extends BuiltAsset = BuiltAsset> = (options: SlotOptions) => T;

/** The HQ and factory slots also hand back their mesh for the world's setters (usage, selection). */
export interface HqAsset extends BuiltAsset {
  mesh: HqControl;
  update(state: unknown, timeMs: number): void;
}
export interface FactoryAsset extends BuiltAsset {
  mesh: FactoryMesh;
  update(state: unknown, timeMs: number): void;
}

const painterlyHq: SlotBuilder<HqAsset> = () => {
  const mesh = createPainterlyHq();
  let lastTime: number | null = null;
  return {
    object: mesh.object,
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

const greyboxHq: SlotBuilder<HqAsset> = () => {
  const mesh = new GreyboxHq();
  let lastTime: number | null = null;
  return {
    object: mesh.object,
    mesh,
    // Same capped easing as the painterly HQ: a stalled tab does not jump the baler.
    update: (_state, timeMs) => {
      const dt = lastTime === null ? 0 : Math.min((timeMs - lastTime) / 1000, 0.1);
      lastTime = timeMs;
      mesh.tick(dt);
    },
    dispose: () => mesh.dispose(),
  };
};

/**
 * The painterly factory (reference 01): the cutaway shell dressed in place, so cars, walkers and
 * flights keep using its anchors. The greybox builder below is unchanged.
 */
const cutawayFactory: SlotBuilder<FactoryAsset> = ({ factory, createCanvas, style }) => {
  if (!factory) throw new Error('the factory slot needs a factory');
  const shell = createPainterlyFactory(factory);
  const mesh = new FactoryMesh(factory, createCanvas ?? defaultCanvas, style, shell);
  return {
    object: mesh.group,
    mesh,
    update: (_state, timeMs) => {
      mesh.tick(timeMs);
      shell.tick(timeMs);
    },
    dispose: () => mesh.dispose(),
  };
};

const painterlyFactory: SlotBuilder<FactoryAsset> = (options) => cutawayFactory(options);

const greyboxFactory: SlotBuilder<FactoryAsset> = ({ factory, createCanvas, style }) => {
  if (!factory) throw new Error('the factory slot needs a factory');
  const mesh = new FactoryMesh(
    factory,
    createCanvas ?? defaultCanvas,
    style,
    createFactoryShell(factory),
  );
  return {
    object: mesh.group,
    mesh,
    update: (_state, timeMs) => mesh.tick(timeMs),
    dispose: () => mesh.dispose(),
  };
};

function shapes(name: string, parts: THREE.Mesh[]): BuiltAsset {
  const object = new THREE.Group();
  object.name = name;
  object.add(...parts);
  return { object, dispose: () => object.removeFromParent() };
}

// `state` for the figure and vehicle slots: whether the person walks or the vehicle drives.
export interface MotionState {
  moving?: boolean;
}

const isMoving = (state: unknown): boolean => (state as MotionState | undefined)?.moving ?? false;

const greyboxFigure: SlotBuilder = ({ role }) => {
  const parts = buildGreyboxFigure(role);
  return {
    object: parts.object,
    update: (state, timeMs) => swingLegs(parts.leftLeg, parts.rightLeg, isMoving(state), timeMs),
    dispose: () => parts.object.removeFromParent(),
  };
};

const vehicleSlot =
  (build: () => GreyboxVehicleParts): SlotBuilder =>
  () => {
    const parts = build();
    return {
      object: parts.object,
      update: (state, timeMs) => spinWheels(parts.wheels, isMoving(state), timeMs),
      dispose: () => parts.object.removeFromParent(),
    };
  };

const greyboxGoKart = vehicleSlot(buildGreyboxGoKart);
const greyboxTruck = vehicleSlot(buildGreyboxTruck);

const greyboxPlane: SlotBuilder = () => buildGreyboxPlane();
const greyboxWarehouse: SlotBuilder = () => buildGreyboxWarehouse();

const greyboxTree: SlotBuilder = () =>
  shapes('prop.tree', [
    piece('prop.tree.trunk', geo.cylinder, M.furniture, [0.4, 2, 0.4], [0, 1, 0]),
    piece('prop.tree.crown', geo.cone, M.wall, [2.4, 3.5, 2.4], [0, 3.75, 0]),
  ]);

const greyboxLamp: SlotBuilder = () =>
  shapes('prop.lamp', [
    piece('prop.lamp.post', geo.cylinder, M.furniture, [0.15, 3, 0.15], [0, 1.5, 0]),
    piece('prop.lamp.head', geo.box, M.wallCutTop, [0.5, 0.35, 0.5], [0, 3.2, 0]),
  ]);

/** Slots with a greybox builder; the rest fall back to the painterly one. */
const greybox: Partial<Record<SlotName, SlotBuilder>> = {
  hq: greyboxHq,
  factory: greyboxFactory,
  figure: greyboxFigure,
  'vehicle.go-kart': greyboxGoKart,
  'vehicle.truck': greyboxTruck,
  'vehicle.plane': greyboxPlane,
  warehouse: greyboxWarehouse,
  'prop.tree': greyboxTree,
  'prop.lamp': greyboxLamp,
};

/**
 * A painterly slot from the asset manifest: the greybox shapes at once, swapped in place for the
 * painterly asset if its file loads. With no file the greybox stays, so the town looks the same.
 */
function fromManifest(slot: SlotName, buildGreybox: SlotBuilder): SlotBuilder {
  return (options) => {
    const asset = buildGreybox(options);
    const { object } = asset;
    const pieces = [...object.children];
    let disposed = false;
    void loadAsset(slot, object).then(({ mesh }) => {
      if (disposed || mesh === object) return;
      // The greybox pieces use shared geometry and materials, and the painterly copy shares the
      // loader's, so there is nothing to free: the swap only changes what hangs off `object`.
      for (const p of pieces) p.removeFromParent();
      object.add(mesh);
    });
    return {
      ...asset,
      dispose: () => {
        disposed = true;
        asset.dispose();
      },
    };
  };
}

/**
 * Painterly builders: hand-made art for HQ and the factory; every other slot loads its painterly
 * asset from the manifest and shows its greybox shapes until then (or for good, with no file).
 */
const painterly: Partial<Record<SlotName, SlotBuilder>> = {
  ...Object.fromEntries(
    Object.entries(greybox).map(([slot, build]) => [slot, fromManifest(slot as SlotName, build)]),
  ),
  hq: painterlyHq,
  factory: painterlyFactory,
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
): FactoryAsset => getSlot('factory', style)({ factory, createCanvas, style }) as FactoryAsset;
