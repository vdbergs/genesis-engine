/**
 * Greybox town extras drawn from the layout: the streets, their driveways, the Gate B footpath
 * and a stop sign on every approach of every crossing, and a text label over HQ, the warehouse
 * and the airstrip. A factory's building already carries its own nameplate; a further worker slot of a factory
 * (`factory#agent`) has no building, so it is drawn here as a labelled grey block with its road.
 */
import * as THREE from 'three';
import { GATE_A_ID, GATE_B_ID, PARKING_ID, parseWorkerSlotId, type TownBuilding, type TownLayout } from '@world/town-layout';
import type { Vec2 } from '@world/town';
import { ROAD_WIDTH } from '@world/road-consts';
import { greyboxMaterials } from './palette';
import { createSignBoard, type SignBoard } from './sign';
import { tagEntity } from '../entities';
import { lineSignState } from '../sign-state';
import type { LineState } from '../line-stage';

const LABEL_W = 256;
const LABEL_H = 64;
const LABEL_HEIGHT: Record<string, number> = { hq: 10, warehouse: 5, airstrip: 4 };
const LABEL_TEXT: Record<string, string> = { hq: 'HQ', warehouse: 'Warehouse', airstrip: 'Airstrip' };

/** Gate, parking bay and plot block sizes and heights. */
const GATE_HEIGHT = 3;
const GATE_LABEL_HEIGHT = 5;
const PLOT_HEIGHT = 3;
const PLOT_LABEL_HEIGHT = 5;
const BAY_WIDTH = 0.3;
const BAY_LENGTH = 4;

/** The staff footpath from Gate B to the lot, and how far a stop sign stands off its approach's axis. */
const FOOTPATH_WIDTH = 1.6;
const STOP_SIDE = 2.2;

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
  /** The stop signs drawn, one on each approach of every crossing. */
  readonly stops: number;
  readonly slots: number;
  /** The gate markers, parking bays and plot blocks drawn, for QA. */
  readonly gates: number;
  readonly bays: number;
  readonly plots: number;
  /** Show the ticket and stage the line in worker slot `slotId` is on; other ids are ignored. */
  setLine(slotId: string, line: LineState | null): void;
  /** The line signs of the worker slot blocks, named `line-sign.<slotId>`. */
  readonly lineSigns: readonly THREE.Object3D[];
  dispose(): void;
}

/** `buildings`: the factories drawn as buildings of their own; the rest get a block here. */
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
  let gates = 0;
  let bays = 0;
  let plots = 0;
  const block = (b: TownBuilding, name: string, height: number, material: THREE.Material): THREE.Mesh => {
    const mesh = new THREE.Mesh(stripGeo, material);
    mesh.name = name;
    mesh.scale.set(b.size.width, height, b.size.depth);
    mesh.position.set(b.position.x, height / 2, b.position.z);
    mesh.rotation.y = b.yaw;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const sign = (text: string, b: TownBuilding, height: number): void => {
    const sprite = labelSprite(text);
    sprite.position.set(b.position.x, height, b.position.z);
    group.add(sprite);
    sprites.push(sprite);
    labels.push(text);
  };
  for (const b of layout.buildings) {
    if (b.type === 'gate') {
      block(b, `gate.${b.id}`, GATE_HEIGHT, greyboxMaterials.wall);
      sign(b.id === GATE_A_ID ? 'Gate A' : 'Gate B', b, GATE_LABEL_HEIGHT);
      gates++;
    } else if (b.type === 'parking') {
      const pad = new THREE.Mesh(stripGeo, greyboxMaterials.road);
      pad.name = `parking.${b.id}`;
      pad.scale.set(b.size.width, 0.05, b.size.depth);
      pad.position.set(b.position.x, 0.025, b.position.z);
      pad.receiveShadow = true;
      group.add(pad);
      for (const [i, space] of (b.spaces ?? []).entries()) {
        const bay = new THREE.Mesh(stripGeo, greyboxMaterials.wallTop);
        bay.name = `bay.${i}`;
        bay.scale.set(BAY_WIDTH, 0.06, BAY_LENGTH);
        bay.position.set(space.x, 0.04, space.z);
        bay.receiveShadow = true;
        group.add(bay);
        bays++;
      }
    } else if (b.type === 'plot') {
      block(b, `plot.${b.id}`, PLOT_HEIGHT, greyboxMaterials.wall);
      sign(b.id, b, PLOT_LABEL_HEIGHT);
      plots++;
    }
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
  // The streets, then the driveways and the Gate B footpath, then a stop sign on every approach.
  let roads = 0;
  // Every strip is the `road.strip` element; which street or driveway it is sits in `userData.street`.
  const strip = (name: string, a: Vec2, b: Vec2, width: number): void => {
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const mesh = new THREE.Mesh(stripGeo, greyboxMaterials.road);
    mesh.name = 'road.strip';
    mesh.userData.street = name;
    mesh.scale.set(width, 0.05, Math.max(length, 0.001));
    mesh.position.set((a.x + b.x) / 2, 0.025, (a.z + b.z) / 2);
    mesh.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
    mesh.receiveShadow = true;
    group.add(tagEntity(mesh, 'road'));
    roads++;
  };
  for (const s of layout.streets) strip(`street.${s.id}`, s.a, s.b, s.width);
  // The airport road and the taxiway are streets already; their driveways would only overlap them.
  for (const d of layout.driveways) {
    if (d.street !== 'airport' && d.street !== 'taxiway') strip(`driveway.${d.building}`, d.door, d.end, ROAD_WIDTH);
  }
  const footpath = layout.roads.find((r) => r.from === GATE_B_ID && r.to === PARKING_ID);
  if (footpath) strip('footpath.gate-b', footpath.a, footpath.b, FOOTPATH_WIDTH);
  let stops = 0;
  for (const c of layout.crossings) {
    for (const stop of c.stops) {
      // Beside the lane, off the street's axis.
      const vertical = stop.approach === 'north' || stop.approach === 'south';
      const side = STOP_SIDE * (stop.approach === 'north' || stop.approach === 'west' ? -1 : 1);
      const at = { x: stop.at.x + (vertical ? side : 0), z: stop.at.z + (vertical ? 0 : side) };
      const sign = new THREE.Group();
      sign.name = `stop-sign.${c.id}.${stop.approach}`;
      const pole = new THREE.Mesh(stripGeo, greyboxMaterials.wallTop);
      pole.scale.set(0.15, 2.2, 0.15);
      pole.position.set(at.x, 1.1, at.z);
      const plate = new THREE.Mesh(stripGeo, greyboxMaterials.wall);
      plate.scale.set(vertical ? 0.9 : 0.1, 0.9, vertical ? 0.1 : 0.9);
      plate.position.set(at.x, 2.4, at.z);
      sign.add(pole, plate);
      group.add(sign);
      stops++;
    }
  }
  return {
    group,
    labels,
    roads,
    stops,
    slots,
    gates,
    bays,
    plots,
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
