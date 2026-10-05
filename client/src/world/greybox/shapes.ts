/** Shared greybox geometry and the named-piece helper. */
import * as THREE from 'three';

// Shared geometry: assets own nothing, so there is nothing to free.
export const geo = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(0.5, 16, 12),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
  cone: new THREE.ConeGeometry(0.5, 1, 16),
};

export type Vec3 = [number, number, number];

export function piece(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  size: Vec3,
  position: Vec3,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.scale.set(...size);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
