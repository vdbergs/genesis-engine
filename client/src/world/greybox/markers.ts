/**
 * Greybox mechanic markers: a grey primitive per marker with a text label, ringed round its
 * anchor (HQ or a factory) so several at one building do not overlap.
 */
import * as THREE from 'three';
import { greyboxMaterials } from './palette';
import { labelSprite } from './town-decor';
import { MARKER_KINDS, type Marker, type MarkerKind } from '../markers';

const RING = 7;
const box = new THREE.BoxGeometry(1, 1, 1);
const cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);

function part(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  size: [number, number, number],
  y: number,
  x = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(...size);
  m.position.set(x, y, 0);
  return m;
}

/** A figure per kind, built from boxes and cylinders so it reads at a glance. */
function figure(kind: MarkerKind): THREE.Group {
  const g = new THREE.Group();
  const m = greyboxMaterials;
  switch (kind) {
    case 'review':
      g.add(part(cyl, m.figure, [1, 2.4, 1], 1.2), part(cyl, m.wallTop, [1.2, 0.3, 1.2], 2.6));
      break;
    case 'rescue':
      g.add(
        part(box, m.figure, [3, 1, 1.6], 0.8),
        part(box, m.wallTop, [1.2, 1.2, 1.6], 1.6, 0.8),
        part(box, m.furniture, [0.3, 2.6, 0.3], 2, -1.1),
      );
      break;
    case 'cleaning':
      g.add(part(cyl, m.furniture, [0.2, 3, 0.2], 1.5), part(box, m.figure, [1.6, 0.4, 0.8], 0.2));
      break;
    case 'needs-you':
      g.add(part(cyl, m.wallTop, [0.2, 5, 0.2], 2.5), part(box, m.needsYou, [2, 1.2, 0.1], 4.4, 1));
      break;
    case 'limit':
      g.add(
        part(box, m.gaugeRed, [4, 0.5, 0.3], 1.6),
        part(box, m.wallTop, [0.3, 1.8, 0.3], 0.9, -1.8),
        part(box, m.wallTop, [0.3, 1.8, 0.3], 0.9, 1.8),
      );
      break;
  }
  return g;
}

interface Drawn {
  object: THREE.Group;
  sprite: THREE.Sprite;
}

export class MarkersMesh {
  readonly group = new THREE.Group();
  private readonly drawn = new Map<string, Drawn>();

  constructor() {
    this.group.name = 'prop.markers'; // Scenery to the legend: it repeats pieces the town already tags.
  }

  /** Names of the markers shown (`kind@anchor`), for QA. */
  get names(): string[] {
    return [...this.drawn.keys()];
  }

  /** `anchors`: ground position per anchor id; a marker whose anchor is missing is not drawn. */
  update(markers: readonly Marker[], anchors: ReadonlyMap<string, { x: number; z: number }>): void {
    const live = new Map<string, Marker>();
    for (const marker of markers) {
      if (anchors.has(marker.anchor)) live.set(`${marker.kind}@${marker.anchor}`, marker);
    }
    for (const [name, d] of [...this.drawn]) {
      if (live.has(name)) continue;
      this.release(d);
      this.drawn.delete(name);
    }
    const perAnchor = new Map<string, number>();
    for (const [name, marker] of live) {
      const at = anchors.get(marker.anchor)!;
      const slot = perAnchor.get(marker.anchor) ?? 0;
      perAnchor.set(marker.anchor, slot + 1);
      const { label } = MARKER_KINDS[marker.kind];
      const counted = marker.count === undefined ? label : `${label} (${marker.count})`;
      const text = marker.reason === undefined ? counted : `${counted} · ${marker.reason}`;
      let d = this.drawn.get(name);
      if (d && d.sprite.name !== `label.${text}`) {
        this.release(d);
        d = undefined;
      }
      if (!d) {
        const object = figure(marker.kind);
        object.name = `marker.${name}`;
        const sprite = labelSprite(text);
        sprite.position.y = marker.reason === undefined ? 7 : 8.5; // clear of the flag
        object.add(sprite);
        this.group.add(object);
        d = { object, sprite };
        this.drawn.set(name, d);
      }
      const angle = slot * 1.3 + 0.6;
      d.object.position.set(at.x + Math.cos(angle) * RING, 0, at.z + Math.sin(angle) * RING);
    }
  }

  private release(d: Drawn): void {
    this.group.remove(d.object);
    d.sprite.material.map?.dispose();
    d.sprite.material.dispose();
  }

  dispose(): void {
    for (const d of this.drawn.values()) this.release(d);
    this.drawn.clear();
  }
}
