/**
 * Dock crates: visual representations of PRs waiting for review.
 * One crate per item in the dock queue, stacked beside the factory.
 */

import * as THREE from 'three';
import type { DockQueueItem } from '@world/types';
import { GE } from './palette';

function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** A dock crate: represents one PR waiting for review. */
export class DockCrate {
  readonly mesh: THREE.Mesh;

  constructor(prNumber: number, material: THREE.Material) {
    this.mesh = box(0.8, 0.8, 0.6, material);
    this.mesh.userData.prNumber = prNumber;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** A dock: visual area with crates stacked for each PR waiting for review. */
export class DockMesh {
  readonly group = new THREE.Group();
  private readonly crates = new Map<number, DockCrate>();
  private readonly material: THREE.Material;

  constructor() {
    this.material = new THREE.MeshLambertMaterial({ color: GE.terracotta });
  }

  /** Sync crates with dock queue items. */
  update(dockQueue: readonly DockQueueItem[]): void {
    const queueNumbers = new Set(dockQueue.map((item) => item.number));

    // Remove crates no longer in queue
    for (const prNumber of [...this.crates.keys()]) {
      if (!queueNumbers.has(prNumber)) {
        const crate = this.crates.get(prNumber)!;
        this.group.remove(crate.mesh);
        crate.dispose();
        this.crates.delete(prNumber);
      }
    }

    // Add or update crates
    let index = 0;
    for (const item of dockQueue) {
      if (!this.crates.has(item.number)) {
        const crate = new DockCrate(item.number, this.material);
        this.crates.set(item.number, crate);
        this.group.add(crate.mesh);
      }
      const crate = this.crates.get(item.number)!;
      crate.mesh.position.set(0, 0.4 + index * 0.85, -1.5);
      index++;
    }
  }

  dispose(): void {
    for (const crate of this.crates.values()) crate.dispose();
    this.crates.clear();
    this.material.dispose();
  }
}
