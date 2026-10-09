/**
 * Greybox review office: a plain block building near HQ with its open front towards HQ, where
 * reviewers and critics work and where cars stop for review. Boxes on shared geometry and
 * palette materials, so nothing is freed.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { REVIEW_OFFICE_HALF } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

const W = REVIEW_OFFICE_HALF.width * 2;
const D = REVIEW_OFFICE_HALF.depth * 2;

export class ReviewOfficeMesh {
  /** Placed by the manager at the office's centre and yaw. */
  readonly group = new THREE.Group();

  constructor() {
    tagEntity(this.group, 'review-office');
    this.group.name = 'review-office';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.group.add(
      piece('review-office.floor', geo.box, M.floor, [W, 0.1, D], [0, 0.05, 0]),
      piece('review-office.back', geo.box, M.wall, [W, 3, 0.3], [0, 1.5, -D / 2 + 0.15]),
      piece('review-office.side-left', geo.box, M.wall, [0.3, 3, D], [-W / 2 + 0.15, 1.5, 0]),
      piece('review-office.side-right', geo.box, M.wall, [0.3, 3, D], [W / 2 - 0.15, 1.5, 0]),
      piece('review-office.roof', geo.box, M.wallTop, [W + 0.4, 0.3, D + 0.4], [0, 3.15, 0]),
      piece('review-office.desk', geo.box, M.furniture, [4, 0.8, 1], [0, 0.5, -1]),
    );
  }

  /** Stand the office at the plan's footprint. */
  place(x: number, z: number, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
    this.group.visible = true;
  }

  dispose(): void {
    this.group.removeFromParent();
  }
}
