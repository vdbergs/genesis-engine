/**
 * Greybox town extras drawn from the layout: a grey road strip from the warehouse and from
 * the airstrip to HQ, and a text label over HQ, the warehouse and the airstrip. A factory's
 * building already carries its own nameplate and road; a further worker slot of a factory
 * (`factory#agent`) has no building, so it is drawn here as a labelled grey block with its road.
 */
import * as THREE from 'three';
import { parseWorkerSlotId, type TownLayout } from '@world/town-layout';
import { ROAD_WIDTH } from '@world/road-consts';
import { greyboxMaterials } from './palette';
import { createSignBoard, type SignBoard } from './sign';
import { lineSignState } from '../sign-state';
import type { LineState } from '../line-stage';

const LABEL_W = 256;
const LABEL_H = 64;
const LABEL_HEIGHT: Record<string, number> = { hq: 10, warehouse: 5, airstrip: 4 };
const LABEL_TEXT: Record<string, string> = { hq: 'HQ', warehouse: 'Warehouse', airstrip: 'Airstrip' };

/** Layout buildings the greybox town does not draw yet (Town v2, part 2). */
const UNDRAWN_TYPES: ReadonlySet<string> = new Set(['gate', 'parking', 'plot']);

const stripGeo = new THREE.BoxGeometry(1, 1, 1);
/** A worker slot block's height, and its label's height above the ground. */
const SLOT_HEIGHT = 4;
const SLOT_LABEL_HEIGHT = 6;

export function labelSprite(text: string): THREE.Sprite {
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  let map: THREE.CanvasTexture | null = null;
  if (canvas) {
    canvas.width = LABEL_W;
    canvas.height = LABEL_H;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#f2f2f2';
      ctx.fillRect(0, 0, LABEL_W, LABEL_H);
      ctx.fillStyle = '#303030';
      ctx.font = 'bold 36px sans-serif';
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

export interface TownDecor {
  readonly group: THREE.Group;
  /** Label texts shown, the number of extra road strips drawn and of worker slot blocks, for QA. */
  readonly labels: string[];
  readonly roads: number;
  readonly slots: number;
  /** Show the ticket and stage the line in worker slot `slotId` is on; other ids are ignored. */
  setLine(slotId: string, line: LineState | null): void;
  /** The line signs of the worker slot blocks, named `line-sign.<slotId>`. */
  readonly lineSigns: readonly THREE.Object3D[];
  dispose(): void;
}

/** `buildings`: the factories drawn as buildings of their own (each with its straight road to HQ). */
export function buildTownDecor(layout: TownLayout, buildings: ReadonlySet<string>): TownDecor {
  const group = new THREE.Group();
  group.name = 'prop.town-decor'; // Scenery to the legend: it repeats pieces the town already tags.
  const labels: string[] = [];
  const sprites: THREE.Sprite[] = [];
  for (const b of layout.buildings) {
    const text = LABEL_TEXT[b.type];
    if (!text) continue;
    const sprite = labelSprite(text);
    sprite.position.set(b.position.x, LABEL_HEIGHT[b.type] ?? 4, b.position.z);
    group.add(sprite);
    sprites.push(sprite);
    labels.push(text);
  }
  let slots = 0;
  const lineBoards = new Map<string, SignBoard>();
  for (const b of layout.buildings) {
    if (b.type !== 'factory' || buildings.has(b.id)) continue;
    const { factoryId, agentId } = parseWorkerSlotId(b.id);
    const block = new THREE.Mesh(stripGeo, greyboxMaterials.wall);
    block.name = `slot.${b.id}`;
    block.scale.set(b.size.width, SLOT_HEIGHT, b.size.depth);
    block.position.set(b.position.x, SLOT_HEIGHT / 2, b.position.z);
    block.rotation.y = b.yaw;
    block.castShadow = true;
    block.receiveShadow = true;
    group.add(block);
    const text = `${factoryId.split('/').pop() ?? factoryId} ${agentId ?? ''}`.trim();
    const sprite = labelSprite(text);
    sprite.position.set(b.position.x, SLOT_LABEL_HEIGHT, b.position.z);
    group.add(sprite);
    sprites.push(sprite);
    labels.push(text);
    // The line sign on the block's front face.
    const board = createSignBoard(`line-sign.${b.id}`, [new THREE.Vector3(b.position.x, 2, b.position.z + b.size.depth / 2 + 0.2)], 3);
    (board.object.material as THREE.MeshBasicMaterial).side = THREE.DoubleSide;
    board.set(0, lineSignState(null));
    group.add(board.object);
    lineBoards.set(b.id, board);
    slots++;
  }
  // Factory buildings draw their own straight road to HQ; the rest (airfield, worker slot blocks,
  // and factories linked to a nearer one) are drawn here. The gates, the lot and the plots are not
  // drawn yet, so neither are their roads.
  const undrawn = new Set(layout.buildings.filter((b) => UNDRAWN_TYPES.has(b.type)).map((b) => b.id));
  const spokes = layout.roads.filter((r) => !undrawn.has(r.from) && !(buildings.has(r.from) && r.to === 'hq'));
  for (const r of spokes) {
    const length = Math.hypot(r.b.x - r.a.x, r.b.z - r.a.z);
    const strip = new THREE.Mesh(stripGeo, greyboxMaterials.road);
    strip.name = `road.${r.from}`;
    strip.scale.set(ROAD_WIDTH, 0.05, Math.max(length, 0.001));
    strip.position.set((r.a.x + r.b.x) / 2, 0.025, (r.a.z + r.b.z) / 2);
    strip.rotation.y = Math.atan2(r.b.x - r.a.x, r.b.z - r.a.z);
    strip.receiveShadow = true;
    group.add(strip);
  }
  return {
    group,
    labels,
    roads: spokes.length,
    slots,
    setLine: (slotId, line) => lineBoards.get(slotId)?.set(0, lineSignState(line)),
    lineSigns: [...lineBoards.values()].map((l) => l.object),
    dispose() {
      for (const l of lineBoards.values()) l.dispose();
      for (const s of sprites) {
        s.material.map?.dispose();
        s.material.dispose();
      }
    },
  };
}
