/**
 * Greybox cooldown marker: a grey hourglass block with a minutes-left label, parented above a
 * ticket's car. Tagged `marker.cooldown` for the legend.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';
import { labelSprite } from './town-decor';

/** Height above the car's centre: clears the car's `#ticket` label and any round badge. */
const MARKER_HEIGHT = 5.2;

export function buildCooldownMarker(issue: number, minutesLeft: number): THREE.Group {
  const object = new THREE.Group();
  object.name = `cooldown-${issue}`;
  object.add(
    piece(`cooldown-${issue}.top`, geo.box, M.wallTop, [0.9, 0.2, 0.9], [0, 0.9, 0]),
    piece(`cooldown-${issue}.upper`, geo.box, M.furniture, [0.6, 0.4, 0.6], [0, 0.6, 0]),
    piece(`cooldown-${issue}.neck`, geo.box, M.wallTop, [0.15, 0.3, 0.15], [0, 0.3, 0]),
    piece(`cooldown-${issue}.lower`, geo.box, M.furniture, [0.6, 0.4, 0.6], [0, 0, 0]),
    piece(`cooldown-${issue}.base`, geo.box, M.wallTop, [0.9, 0.2, 0.9], [0, -0.3, 0]),
  );
  const label = labelSprite(`${minutesLeft} min`);
  label.position.set(0, 1.6, 0);
  object.add(label);
  object.position.y = MARKER_HEIGHT;
  tagEntity(object, 'marker.cooldown');
  return object;
}

export function freeCooldownMarker(object: THREE.Group): void {
  object.traverse((o) => {
    if (o instanceof THREE.Sprite) {
      o.material.map?.dispose();
      o.material.dispose();
    }
  });
  object.removeFromParent();
}
