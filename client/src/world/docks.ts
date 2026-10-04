/**
 * Dock visualization: where pull requests queue waiting for review.
 * One crate per PR, stacked with instancing for performance.
 */

import * as THREE from 'three';
import type { DockQueueItem } from '@world/types';

const BRASS = 0xb58a32;
const TERRACOTTA = 0xc4643f;

export interface DockMesh {
  group: THREE.Group;
  platform: THREE.Mesh;
  crates: THREE.InstancedMesh;
}

/** Create a simple wooden crate geometry. */
function createCrateGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(0.6, 0.6, 0.6);
  return geometry;
}

/** Create a dock area with platform and stacked crates for PR queue. */
export function createDock(position: THREE.Vector3, queueItems: DockQueueItem[]): DockMesh {
  const group = new THREE.Group();
  group.position.copy(position);

  const platformGeom = new THREE.BoxGeometry(2, 0.3, 1.5);
  const platformMat = new THREE.MeshLambertMaterial({ color: TERRACOTTA });
  const platform = new THREE.Mesh(platformGeom, platformMat);
  platform.position.y = 0.15;
  platform.castShadow = true;
  platform.receiveShadow = true;
  group.add(platform);

  const crateGeom = createCrateGeometry();
  const crateMat = new THREE.MeshLambertMaterial({ color: BRASS });
  const crates = new THREE.InstancedMesh(crateGeom, crateMat, Math.max(queueItems.length, 1));
  crates.position.y = 0.45;
  group.add(crates);

  const dock: DockMesh = {
    group,
    platform,
    crates,
  };

  updateDock(dock, queueItems);
  return dock;
}

/** Update dock crates based on queued PRs. */
export function updateDock(dock: DockMesh, queueItems: DockQueueItem[]): void {
  dock.crates.count = queueItems.length;

  const matrix = new THREE.Matrix4();
  for (let i = 0; i < queueItems.length; i++) {
    const xOffset = (i % 2) * 0.7 - 0.35;
    const zOffset = Math.floor(i / 2) * 0.7;
    const yOffset = 0.3 * Math.floor(i / 2);

    matrix.makeTranslation(xOffset, yOffset, zOffset);
    dock.crates.setMatrixAt(i, matrix);
  }

  if (queueItems.length > 0) {
    dock.crates.instanceMatrix.needsUpdate = true;
  }
}
