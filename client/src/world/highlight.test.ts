import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { seededTown } from './legend-fixture';

const outlines = (scene: THREE.Scene): THREE.Object3D[] =>
  scene.getObjectByName('entity-highlight')?.children.filter((c) => c.visible) ?? [];

/** Every piece's material and userData, to show the highlight leaves them alone. */
function snapshot(scene: THREE.Scene): unknown[] {
  const out: unknown[] = [];
  scene.traverse((obj) => {
    if (obj.name.startsWith('entity-highlight')) return;
    out.push([obj.uuid, (obj as THREE.Mesh).material, JSON.stringify(obj.userData)]);
  });
  return out;
}

describe('legend hover highlight', () => {
  it('outlines one box per car and touches no material or userData', () => {
    const { scene, world } = seededTown();
    const before = snapshot(scene);
    world.highlight('car');
    expect(outlines(scene)).toHaveLength(2);
    expect(snapshot(scene)).toEqual(before);
  });

  it('outlines each shown crate and each instanced review crate', () => {
    const { scene, world } = seededTown(5);
    world.highlight('crate');
    expect(outlines(scene)).toHaveLength(5);
    world.highlight('review-crate');
    expect(outlines(scene)).toHaveLength(3);
  });

  it('clears on null and on dispose', () => {
    const { scene, world } = seededTown();
    const before = snapshot(scene);
    world.highlight('factory');
    expect(outlines(scene)).toHaveLength(4);
    world.highlight(null);
    expect(outlines(scene)).toHaveLength(0);
    expect(snapshot(scene)).toEqual(before);
    world.highlight('worker');
    world.dispose();
    expect(scene.getObjectByName('entity-highlight')).toBeUndefined();
  });
});
