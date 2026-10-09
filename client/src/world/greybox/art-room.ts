/**
 * Greybox art room: a plain block building with its open front towards HQ, the artist standing
 * at a desk (a busy marker glows over it while a design is made), figures that walked over from
 * the lines and the delivery truck on the road. Everything shares geometry and palette materials.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import type { ArtMover, ArtView } from '../art-trips';
import { PLOT_HALF } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

const W = PLOT_HALF.width * 2;
const D = PLOT_HALF.depth * 2;

export class ArtRoomMesh {
  /** Placed by the manager at the art-room plot's centre and yaw (local +z towards HQ). */
  readonly group = new THREE.Group();
  /** The truck, on the road in world space. */
  readonly truck = new THREE.Group();
  /** Figures from the lines, in world space; one per open request. */
  readonly walkers = new THREE.Group();
  /** Always visible once placed: the artist waits at the desk. */
  readonly artist: THREE.Object3D;
  /** Shown while a design is being made. */
  readonly busy: THREE.Object3D;

  constructor() {
    tagEntity(this.group, 'art-room');
    this.group.name = 'art-room';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.artist = new THREE.Group();
    this.artist.name = 'art-room.artist';
    this.artist.add(
      piece('art-room.artist.body', geo.cylinder, M.figure, [0.5, 1.2, 0.5], [0, 0.7, 0]),
      piece('art-room.artist.head', geo.sphere, M.figure, [0.45, 0.45, 0.45], [0, 1.55, 0]),
    );
    this.artist.position.set(0, 0, -0.6);
    this.busy = piece('art-room.busy', geo.sphere, M.gaugeAmber, [0.4, 0.4, 0.4], [0, 2.3, -0.6]);
    this.busy.visible = false;
    this.group.add(
      piece('art-room.floor', geo.box, M.floor, [W, 0.1, D], [0, 0.05, 0]),
      piece('art-room.back', geo.box, M.wall, [W, 3, 0.3], [0, 1.5, -D / 2 + 0.15]),
      piece('art-room.side-left', geo.box, M.wall, [0.3, 3, D], [-W / 2 + 0.15, 1.5, 0]),
      piece('art-room.side-right', geo.box, M.wall, [0.3, 3, D], [W / 2 - 0.15, 1.5, 0]),
      piece('art-room.roof', geo.box, M.wallTop, [W + 0.4, 0.3, D + 0.4], [0, 3.15, 0]),
      piece('art-room.desk', geo.box, M.furniture, [2.4, 0.8, 1], [0, 0.5, -1.6]),
      this.artist,
      this.busy,
    );

    tagEntity(this.truck, 'art-room');
    this.truck.name = 'art-room.truck';
    this.truck.visible = false;
    this.truck.add(
      piece('art-room.truck.cab', geo.box, M.furniture, [1.6, 1.3, 1.2], [0, 0.65, 1.1]),
      piece('art-room.truck.bed', geo.box, M.figure, [1.6, 0.4, 2], [0, 0.4, -0.5]),
      piece('art-room.truck.cargo', geo.box, M.floor, [1, 0.6, 1], [0, 0.9, -0.5]),
    );
    this.walkers.name = 'art-room.walkers';
  }

  /** Stand the building at the plot's footprint. */
  place(x: number, z: number, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
    this.group.visible = true;
  }

  setBusy(busy: boolean): void {
    this.busy.visible = busy;
  }

  /** Move the figures and the truck to their states. */
  update(view: ArtView): void {
    this.setBusy(view.artistBusy);
    const first = view.trucks[0];
    this.truck.visible = first !== undefined;
    if (first) this.moveTruck(first);
    while (this.walkers.children.length > view.walkers.length) this.walkers.remove(this.walkers.children[this.walkers.children.length - 1]!);
    while (this.walkers.children.length < view.walkers.length) {
      const i = this.walkers.children.length;
      this.walkers.add(piece(`art-room.walker.${i}`, geo.cylinder, M.figure, [0.5, 1.4, 0.5], [0, 0.7, 0]));
    }
    view.walkers.forEach((walker, i) => this.walkers.children[i]!.position.set(walker.x, 0.7, walker.z));
  }

  private moveTruck(state: ArtMover): void {
    this.truck.position.set(state.x, 0, state.z);
    this.truck.rotation.y = state.heading;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.truck.removeFromParent();
    this.walkers.removeFromParent();
  }
}
