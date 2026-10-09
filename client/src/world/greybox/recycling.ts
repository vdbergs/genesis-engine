/**
 * Greybox recycling yard: a plain bin that shows its count, a figure carrying a box to it, and the
 * dumpster truck that empties it. Palette greys only.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { RECYCLING_BIN_CAPACITY, type RecyclingActorState } from '../recycling';
import { buildGreyboxTruck, PERSON_HEIGHT } from './figures';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';
import { labelSprite } from './town-decor';

/** The bin stands this far beside the end of the road. */
export const BIN_OFFSET_X = 3;
const BIN_SIZE = { width: 2, height: 1.4, depth: 1.6 };
const BOX_SIZE = 0.5;
const capsuleGeo = new THREE.CapsuleGeometry(0.35, PERSON_HEIGHT - 0.7, 4, 12);

export class RecyclingMesh {
  /** Placed by the manager where the recycling yard's road ends. */
  readonly group = new THREE.Group();
  private readonly actors = new Map<number, THREE.Group>();
  private label: { text: string; sprite: THREE.Sprite } | null = null;

  constructor() {
    tagEntity(this.group, 'recycling-yard');
    this.group.name = 'recycling-yard';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.group.add(
      piece('recycling.bin', geo.box, M.furniture, [BIN_SIZE.width, BIN_SIZE.height, BIN_SIZE.depth], [BIN_OFFSET_X, BIN_SIZE.height / 2, 0]),
      piece('recycling.lid', geo.box, M.wall, [BIN_SIZE.width + 0.2, 0.15, BIN_SIZE.depth + 0.2], [BIN_OFFSET_X, BIN_SIZE.height + 0.07, 0]),
    );
  }

  place(x: number, z: number): void {
    this.group.visible = true;
    this.group.position.set(x, 0, z);
  }

  update(count: number, actors: readonly RecyclingActorState[]): void {
    const text = `${count}/${RECYCLING_BIN_CAPACITY}`;
    if (this.label?.text !== text) {
      if (this.label) this.release(this.label.sprite);
      const sprite = labelSprite(text);
      sprite.position.set(BIN_OFFSET_X, 3, 0);
      this.group.add(sprite);
      this.label = { text, sprite };
    }
    const ids = new Set(actors.map((a) => a.id));
    for (const [id, object] of [...this.actors]) {
      if (ids.has(id)) continue;
      object.removeFromParent();
      this.actors.delete(id);
    }
    for (const state of actors) {
      let object = this.actors.get(state.id);
      if (!object) {
        object = state.kind === 'truck' ? buildGreyboxTruck().object : this.buildFigure();
        // Actors move in world space, so they live beside the group rather than inside it.
        tagEntity(object, 'recycling-yard');
        this.actors.set(state.id, object);
        this.group.parent?.add(object);
      }
      object.position.set(state.x, 0, state.z);
      object.rotation.y = state.heading;
      const box = object.getObjectByName('recycling.box');
      if (box) box.visible = state.carrying;
    }
  }

  get actorCount(): number {
    return this.actors.size;
  }

  private buildFigure(): THREE.Group {
    const figure = new THREE.Group();
    figure.name = 'recycling.figure';
    const body = new THREE.Mesh(capsuleGeo, M.figure);
    body.position.y = PERSON_HEIGHT / 2;
    body.castShadow = true;
    figure.add(body, piece('recycling.box', geo.box, M.wallCutTop, [BOX_SIZE, BOX_SIZE, BOX_SIZE], [0, 1.1, 0.5]));
    return figure;
  }

  private release(sprite: THREE.Sprite): void {
    this.group.remove(sprite);
    sprite.material.map?.dispose();
    sprite.material.dispose();
  }

  dispose(): void {
    if (this.label) this.release(this.label.sprite);
    this.label = null;
    for (const object of this.actors.values()) object.removeFromParent();
    this.actors.clear();
    this.group.removeFromParent();
  }
}
