/**
 * Greybox commuters: a smooth grey capsule per worker walking the roads, person
 * height and limbless, so it reads apart from the boxy cars. One shared geometry
 * and the palette's figure material; nothing is freed per capsule.
 */
import * as THREE from 'three';
import type { CommuterState } from '../commuters';
import { tagEntity } from '../entities';
import { PERSON_HEIGHT } from './figures';
import { greyboxMaterials as M } from './palette';

const RADIUS = 0.35;
const capsuleGeo = new THREE.CapsuleGeometry(RADIUS, PERSON_HEIGHT - 2 * RADIUS, 4, 12);
/** A walker bobs this high, this many times a second. */
const BOB = 0.06;
const BOB_HZ = 3.6;

/** All commuters in town: adds, moves and removes capsules to match the tracker's states. */
export class CommutersMesh {
  readonly group = new THREE.Group();
  private capsules = new Map<string, THREE.Mesh>();

  constructor() {
    this.group.name = 'commuters';
  }

  update(states: readonly CommuterState[], timeMs = 0): void {
    const keys = new Set(states.map((s) => s.key));
    for (const [key, capsule] of [...this.capsules]) {
      if (keys.has(key)) continue;
      capsule.removeFromParent();
      this.capsules.delete(key);
    }
    for (const state of states) {
      let capsule = this.capsules.get(state.key);
      if (!capsule) {
        capsule = new THREE.Mesh(capsuleGeo, M.figure);
        capsule.name = `commuter.${state.key}`;
        tagEntity(capsule, 'worker').castShadow = true;
        this.capsules.set(state.key, capsule);
        this.group.add(capsule);
      }
      const bob = state.walking ? BOB * Math.abs(Math.sin((timeMs / 1000) * BOB_HZ * Math.PI)) : 0;
      capsule.position.set(state.x, PERSON_HEIGHT / 2 + bob, state.z);
      capsule.rotation.y = state.heading;
    }
  }

  get count(): number {
    return this.capsules.size;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.clear();
    this.capsules.clear();
  }
}
