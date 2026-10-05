/** A few primitive shapes in palette colours, to show the look before the buildings land. */
import * as THREE from 'three';
import { GE } from '../world/palette';
import { createPainterlyMaterial } from './painterly-material';

export function createTestScene(): THREE.Group {
  const group = new THREE.Group();
  const add = (
    geometry: THREE.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
  ): void => {
    const mesh = new THREE.Mesh(geometry, createPainterlyMaterial(color));
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  add(new THREE.BoxGeometry(8, 6, 8), GE.ochre, -14, 3.8, 0);
  add(new THREE.ConeGeometry(6.5, 4, 4), GE.terracotta, -14, 9.8, 0);
  add(new THREE.SphereGeometry(4, 32, 20), GE.teal, 0, 4.8, 10);
  add(new THREE.CylinderGeometry(3, 3, 9, 24), GE.slate, 14, 5.3, 0);
  add(new THREE.TorusKnotGeometry(3, 1, 96, 12), GE.moss, 0, 5, -12);
  add(new THREE.BoxGeometry(3, 3, 3), GE.brass, 8, 2.3, 10);
  return group;
}

export function disposeTestScene(group: THREE.Group): void {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
}
