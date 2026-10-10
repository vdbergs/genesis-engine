import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ENTITY_REGISTRY, ENTITY_TYPES, entityTypeOf, missingEntries, tagEntity, type EntityEntry } from './entities';
import { seededTown } from './legend-fixture';
import { NEEDS_YOU_REASONS } from './markers';

/** Pieces that are scenery, not something the legend explains. */
const isScenery = (obj: THREE.Object3D): boolean => {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o.name.startsWith('prop.')) return true;
  return false;
};

const isDrawn = (obj: THREE.Object3D): boolean =>
  (obj as THREE.Mesh).isMesh || (obj as THREE.Sprite).isSprite || (obj as THREE.Line).isLine;

/** Every type the town spawns, and every drawn piece that no entity type covers. */
function walk(scene: THREE.Scene): { found: Set<string>; untagged: string[] } {
  const found = new Set<string>();
  const untagged: string[] = [];
  scene.traverse((obj) => {
    const type = obj.userData.entityType as string | undefined;
    if (type) found.add(type);
    if (isDrawn(obj) && !entityTypeOf(obj) && !isScenery(obj)) untagged.push(obj.name || obj.type);
  });
  return { found, untagged };
}

describe('entity registry', () => {
  it('has a non-empty name and meaning for every entity type the town spawns', () => {
    const { scene } = seededTown();
    const { found, untagged } = walk(scene);
    expect(untagged).toEqual([]);
    expect([...found].sort()).toEqual(
      [
        'hq', 'factory', 'road', 'car', 'worker', 'agent', 'warehouse', 'crate', 'airstrip', 'plane',
        'review-crate', 'marker.needs-you', 'marker.fuel-limit', 'marker.warehouse-overflow',
        'marker.plane-grounded', 'marker.flight-skipped', 'marker.countdown', 'check-bay', 'check-queue', 'marker.drain-gate', 'marker.held',
        'marker.headroom-down', 'marker.restart-due', 'laya-desk', 'laya-desk.local', 'laya-desk.fallback', 'qa-lab', 'archive', 'art-room',
        'recycling-yard', 'canteen',
      ].sort(),
    );
    expect(missingEntries(found, ENTITY_REGISTRY)).toEqual([]);
    for (const type of ENTITY_TYPES) {
      expect(ENTITY_REGISTRY[type].name.trim()).not.toBe('');
      expect(ENTITY_REGISTRY[type].meaning.trim()).not.toBe('');
    }
  });

  it('fails when a spawned type has no entry', () => {
    const { found } = walk(seededTown().scene);
    const withoutPlane: Record<string, EntityEntry> = { ...ENTITY_REGISTRY };
    delete withoutPlane.plane;
    expect(missingEntries(found, withoutPlane)).toEqual(['plane']);
  });

  it('fails when an entry has an empty name or meaning', () => {
    const registry = { ...ENTITY_REGISTRY, car: { name: ' ', meaning: 'x' }, crate: { name: 'Crate', meaning: '' } };
    expect(missingEntries(ENTITY_TYPES, registry).sort()).toEqual(['car', 'crate']);
  });

  it('fails the walk when a spawned piece is not tagged', () => {
    const { scene } = seededTown();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    expect(walk(scene).untagged).toEqual(['Mesh']);
  });

  it('tags the root, so a piece swapped for painterly art keeps its tag', () => {
    const root = tagEntity(new THREE.Group(), 'warehouse');
    root.add(new THREE.Mesh());
    expect(entityTypeOf(root.children[0])).toBe('warehouse');
  });

  it('has a legend entry for every needs-you reason code', () => {
    for (const reason of NEEDS_YOU_REASONS) {
      expect(ENTITY_TYPES).toContain(`marker.needs-you.${reason}`);
      expect(ENTITY_REGISTRY[`marker.needs-you.${reason}`].name).toContain(reason);
    }
  });
});
