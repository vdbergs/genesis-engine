/**
 * Greybox canteen: a small block building with its open front towards HQ, and the figures that
 * walked over from their lines for the lunch break. Shares geometry and palette materials.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import type { LunchWalker } from '../lunch-trips';
import { PLOT_HALF } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

const W = PLOT_HALF.width * 2;
const D = PLOT_HALF.depth * 2;

export class CanteenMesh {
  /** Placed by the manager at the canteen plot's centre and yaw (local +z towards HQ). */
  readonly group = new THREE.Group();
  /** Figures out for lunch, in world space; one per worker. */
  readonly walkers = new THREE.Group();

  constructor() {
    tagEntity(this.group, 'canteen');
    this.group.name = 'canteen';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.group.add(
      piece('canteen.floor', geo.box, M.floor, [W, 0.1, D], [0, 0.05, 0]),
      piece('canteen.back', geo.box, M.wall, [W, 3, 0.3], [0, 1.5, -D / 2 + 0.15]),
      piece('canteen.side-left', geo.box, M.wall, [0.3, 3, D], [-W / 2 + 0.15, 1.5, 0]),
      piece('canteen.side-right', geo.box, M.wall, [0.3, 3, D], [W / 2 - 0.15, 1.5, 0]),
      piece('canteen.roof', geo.box, M.wallTop, [W + 0.4, 0.3, D + 0.4], [0, 3.15, 0]),
      piece('canteen.counter', geo.box, M.furniture, [4, 0.9, 1], [0, 0.5, -3]),
      piece('canteen.table', geo.box, M.furniture, [2.4, 0.7, 1.2], [0, 0.45, 0.5]),
    );
    this.walkers.name = 'canteen.walkers';
  }

  /** Stand the building at the plot's footprint. */
  place(x: number, z: number, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
    this.group.visible = true;
  }

  update(walkers: readonly LunchWalker[]): void {
    while (this.walkers.children.length > walkers.length) this.walkers.remove(this.walkers.children[this.walkers.children.length - 1]!);
    while (this.walkers.children.length < walkers.length) {
      const i = this.walkers.children.length;
      this.walkers.add(piece(`canteen.walker.${i}`, geo.cylinder, M.figure, [0.5, 1.4, 0.5], [0, 0.7, 0]));
    }
    walkers.forEach((walker, i) => this.walkers.children[i]!.position.set(walker.x, 0.7, walker.z));
  }

  dispose(): void {
    this.group.removeFromParent();
    this.walkers.removeFromParent();
  }
}
