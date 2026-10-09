/**
 * Greybox Laya desk: a grey desk beside HQ with two lamps and two labels. A decision Laya made
 * herself pulses the green round lamp; a fallback to the cloud model pulses the amber square one.
 * One label shows the running counts, the other the type of the last decision.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { LAYA_ROLE_LABEL, type LayaDeskView } from '../laya-desk';
import { LAYA_DESK_HALF } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';
import { labelSprite } from './town-decor';

/** A lamp's pulse: it swells by this much and settles over this many ms. */
const PULSE_SCALE = 0.8;
const PULSE_MS = 900;
const LAMP_SIZE = 0.9;

interface Label {
  text: string;
  sprite: THREE.Sprite;
}

export class LayaDeskMesh {
  /** Placed by the manager at the desk's centre and yaw. */
  readonly group = new THREE.Group();
  private readonly localLamp: THREE.Mesh;
  private readonly fallbackLamp: THREE.Mesh;
  private counts: Label | null = null;
  private last: Label | null = null;
  private flashes = 0;
  /** Ms left of each lamp's pulse. */
  private localLeft = 0;
  private fallbackLeft = 0;

  constructor() {
    tagEntity(this.group, 'laya-desk');
    this.group.name = 'laya-desk';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    const { width, depth } = LAYA_DESK_HALF;
    this.group.add(piece('laya-desk.top', geo.box, M.furniture, [width * 2, 0.9, depth * 2], [0, 0.45, 0]));
    this.localLamp = tagEntity(
      piece('laya-desk.local', geo.sphere, M.gaugeGreen, [LAMP_SIZE, LAMP_SIZE, LAMP_SIZE], [-width / 2, 1.4, 0]),
      'laya-desk.local',
    );
    this.fallbackLamp = tagEntity(
      piece('laya-desk.fallback', geo.box, M.gaugeAmber, [LAMP_SIZE, LAMP_SIZE, LAMP_SIZE], [width / 2, 1.4, 0]),
      'laya-desk.fallback',
    );
    this.group.add(this.localLamp, this.fallbackLamp);
  }

  place(x: number, z: number, yaw: number): void {
    this.group.visible = true;
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
  }

  update(view: LayaDeskView, dtMs: number): void {
    if (view.flashes !== this.flashes) {
      this.flashes = view.flashes;
      if (view.lastFallback) this.fallbackLeft = PULSE_MS;
      else this.localLeft = PULSE_MS;
    }
    this.localLeft = Math.max(0, this.localLeft - dtMs);
    this.fallbackLeft = Math.max(0, this.fallbackLeft - dtMs);
    this.pulse(this.localLamp, this.localLeft);
    this.pulse(this.fallbackLamp, this.fallbackLeft);
    this.counts = this.relabel(this.counts, `L ${view.local}   C ${view.fallbacks}`, 3.6);
    this.last = this.relabel(this.last, view.lastRole ? LAYA_ROLE_LABEL[view.lastRole] : 'idle', 5);
  }

  private pulse(lamp: THREE.Mesh, left: number): void {
    const s = 1 + PULSE_SCALE * (left / PULSE_MS);
    lamp.scale.set(LAMP_SIZE * s, LAMP_SIZE * s, LAMP_SIZE * s);
  }

  private relabel(label: Label | null, text: string, height: number): Label {
    if (label?.text === text) return label;
    if (label) this.release(label);
    const sprite = labelSprite(text);
    sprite.position.y = height;
    this.group.add(sprite);
    return { text, sprite };
  }

  private release(label: Label): void {
    this.group.remove(label.sprite);
    label.sprite.material.map?.dispose();
    label.sprite.material.dispose();
  }

  dispose(): void {
    if (this.counts) this.release(this.counts);
    if (this.last) this.release(this.last);
    this.counts = this.last = null;
    this.group.removeFromParent();
  }
}
