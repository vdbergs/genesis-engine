import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { greyboxMaterials } from './palette';
import { RecyclingMesh } from './recycling';

const materials = new Set<THREE.Material>(Object.values(greyboxMaterials));

describe('greybox recycling yard', () => {
  it('draws a bin hidden until placed, with only palette materials', () => {
    const mesh = new RecyclingMesh();
    expect(mesh.group.visible).toBe(false);
    mesh.place(5, 60);
    expect(mesh.group.visible).toBe(true);
    mesh.group.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(materials.has(o.material as THREE.Material)).toBe(true);
    });
    mesh.dispose();
  });

  it('adds and removes a figure and a truck to match the states, and labels the count', () => {
    const scene = new THREE.Scene();
    const mesh = new RecyclingMesh();
    scene.add(mesh.group);
    mesh.update(2, [
      { id: 1, kind: 'figure', x: 1, z: 2, heading: 0, carrying: true },
      { id: 2, kind: 'truck', x: 3, z: 4, heading: 0, carrying: false },
    ]);
    expect(mesh.actorCount).toBe(2);
    expect(scene.getObjectByName('label.2/5')).toBeDefined();
    mesh.update(3, []);
    expect(mesh.actorCount).toBe(0);
    expect(scene.getObjectByName('label.2/5')).toBeUndefined();
    mesh.dispose();
    expect(scene.children).toHaveLength(0);
  });
});
