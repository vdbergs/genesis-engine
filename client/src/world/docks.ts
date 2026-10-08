/**
 * The dock: one crate per PR waiting for review. All crates are one instanced
 * mesh over shared geometry; the queue length only changes the instance count.
 */

import * as THREE from 'three';
import type { DockQueueItem } from '@world/types';
import { tagEntity } from './entities';
import { GE } from './palette';
import { crateSpot, MAX_CRATES } from './visuals';

const crateGeo = new THREE.BoxGeometry(0.8, 0.8, 0.6);
const crateMat = new THREE.MeshLambertMaterial({ color: GE.terracotta });

export class DockMesh {
  readonly group = new THREE.Group();
  private readonly crates = new THREE.InstancedMesh(crateGeo, crateMat, MAX_CRATES);
  private prNumbers: number[] = [];

  constructor() {
    const m = new THREE.Matrix4();
    for (let i = 0; i < MAX_CRATES; i++) {
      const s = crateSpot(i);
      this.crates.setMatrixAt(i, m.makeTranslation(s.x, s.y, s.z));
    }
    this.crates.count = 0;
    this.crates.frustumCulled = false;
    this.crates.castShadow = true;
    this.crates.receiveShadow = true;
    this.group.add(tagEntity(this.crates, 'review-crate'));
  }

  /** Show one crate per queued PR, oldest first. */
  update(dockQueue: readonly DockQueueItem[]): void {
    this.prNumbers = dockQueue.slice(0, MAX_CRATES).map((item) => item.number);
    this.crates.count = this.prNumbers.length;
  }

  /** PR numbers of the crates shown, in queue order. */
  get cratePrs(): readonly number[] {
    return this.prNumbers;
  }

  get crateCount(): number {
    return this.crates.count;
  }

  dispose(): void {
    this.crates.dispose();
  }
}
