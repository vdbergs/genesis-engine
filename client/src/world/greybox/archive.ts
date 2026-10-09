/**
 * Greybox archive: a plain block building with its open front towards HQ, a stack of grey boxes
 * (one per archived ticket, capped, the rest on the count sign) and the delivery truck on the road.
 * Boxes and parts share geometry and palette materials; only the sign owns a texture.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { archiveSignText, boxCount, type TruckState } from '../archive-trips';
import { GE } from '../palette';
import { PLOT_HALF } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';
import { createSignBoard } from './sign';

const W = PLOT_HALF.width * 2;
const D = PLOT_HALF.depth * 2;
const BOX = 0.9;
/** Boxes stand in columns of this many across the building's floor, 3 high. */
const PER_ROW = 4;
const PER_COLUMN = 3;

export class ArchiveMesh {
  /** Placed by the manager at the archive plot's centre and yaw (local +z towards HQ). */
  readonly group = new THREE.Group();
  /** The truck, on the road in world space. */
  readonly truck = new THREE.Group();
  private readonly boxes = new THREE.Group();
  private readonly sign = createSignBoard('archive.count', [new THREE.Vector3(0, 4.2, D / 2 + 0.2)], 4);
  private readonly cargo = new THREE.Group();
  private shown = -1;
  private loaded = -1;
  /** The text on the count sign, as last drawn. */
  signText = '';

  constructor() {
    tagEntity(this.group, 'archive');
    this.group.name = 'archive';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.boxes.name = 'archive.boxes';
    this.group.add(
      piece('archive.floor', geo.box, M.floor, [W, 0.1, D], [0, 0.05, 0]),
      piece('archive.back', geo.box, M.wall, [W, 3, 0.3], [0, 1.5, -D / 2 + 0.15]),
      piece('archive.side-left', geo.box, M.wall, [0.3, 3, D], [-W / 2 + 0.15, 1.5, 0]),
      piece('archive.side-right', geo.box, M.wall, [0.3, 3, D], [W / 2 - 0.15, 1.5, 0]),
      piece('archive.roof', geo.box, M.wallTop, [W + 0.4, 0.3, D + 0.4], [0, 3.15, 0]),
      this.boxes,
      this.sign.object,
    );
    this.setCount(0);

    tagEntity(this.truck, 'archive');
    this.truck.name = 'archive.truck';
    this.truck.visible = false;
    this.cargo.name = 'archive.truck.cargo';
    this.truck.add(
      piece('archive.truck.cab', geo.box, M.furniture, [2, 1.6, 1.4], [0, 0.8, 1.4]),
      piece('archive.truck.bed', geo.box, M.figure, [2, 0.4, 2.6], [0, 0.4, -0.7]),
      this.cargo,
    );
  }

  /** Stand the building at the plot's footprint. */
  place(x: number, z: number, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
    this.group.visible = true;
  }

  /** Show `count` archived tickets: one box each up to the cap, and the number on the sign. */
  setCount(count: number): void {
    if (count === this.shown) return;
    this.shown = count;
    const { boxes } = boxCount(count);
    this.boxes.clear();
    for (let i = 0; i < boxes; i++) {
      const column = Math.floor(i / PER_COLUMN);
      const x = ((column % PER_ROW) - (PER_ROW - 1) / 2) * (BOX + 0.4);
      const z = -D / 2 + 1.2 + Math.floor(column / PER_ROW) * (BOX + 0.4);
      this.boxes.add(piece(`archive.box.${i}`, geo.box, M.furniture, [BOX, BOX, BOX], [x, 0.1 + BOX / 2 + (i % PER_COLUMN) * BOX, z]));
    }
    this.signText = archiveSignText(count);
    this.sign.set(0, { kind: count > 0 ? 'working' : 'idle', text: this.signText, stateColor: count > 0 ? GE.inkSoft : GE.dim });
  }

  /** Move the truck to its state, or park it out of sight at HQ when it is not on the road. */
  updateTruck(state: TruckState | null): void {
    this.truck.visible = state !== null;
    if (!state) return;
    this.truck.position.set(state.x, 0, state.z);
    this.truck.rotation.y = state.heading;
    if (state.loaded === this.loaded) return;
    this.loaded = state.loaded;
    this.cargo.clear();
    for (let i = 0; i < Math.min(state.loaded, 6); i++) {
      this.cargo.add(piece(`archive.truck.box.${i}`, geo.box, M.furniture, [0.8, 0.8, 0.8], [(i % 2) * 0.9 - 0.45, 1, -1.4 + Math.floor(i / 2) * 0.9]));
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.truck.removeFromParent();
    this.sign.dispose();
  }
}
