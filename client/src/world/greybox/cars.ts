/**
 * Greybox cars: a grey box per ticket on the road, tagged with a `#ticket` label above it.
 * The box geometry and material are shared; the label sprite (and its texture) belongs to
 * one car and is freed when the car arrives.
 */
import * as THREE from 'three';
import type { CarState } from '../trips';
import { greyboxMaterials as M } from './palette';
import type { CooldownMarker } from '../cooldown';
import { buildCooldownMarker, freeCooldownMarker } from './cooldown-marker';

const LABEL_W = 128;
const LABEL_H = 48;
const CAR_SIZE = { width: 1.8, height: 1.2, length: 3.6 };
const LABEL_HEIGHT = 2.6;
const carGeo = new THREE.BoxGeometry(CAR_SIZE.width, CAR_SIZE.height, CAR_SIZE.length);

function labelSprite(text: string): THREE.Sprite {
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  let map: THREE.CanvasTexture | null = null;
  if (canvas) {
    canvas.width = LABEL_W;
    canvas.height = LABEL_H;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#f2f2f2';
      ctx.fillRect(0, 0, LABEL_W, LABEL_H);
      ctx.fillStyle = '#303030';
      ctx.font = 'bold 30px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, LABEL_W / 2, LABEL_H / 2);
    }
    map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
  sprite.name = `label.${text}`;
  sprite.scale.set(2.4, (2.4 * LABEL_H) / LABEL_W, 1);
  sprite.renderOrder = 10;
  return sprite;
}

function freeLabel(sprite: THREE.Sprite): void {
  sprite.material.map?.dispose();
  sprite.material.dispose();
}

interface Car {
  box: THREE.Mesh;
  label: THREE.Sprite;
  halted: boolean;
  ticket: number;
  cooldown: { minutes: number; object: THREE.Group } | null;
}

/** All cars in town: adds, moves and removes boxes to match the tracker's states. */
export class CarsMesh {
  readonly group = new THREE.Group();
  private cars = new Map<string, Car>();
  /** Minutes left per ticket in failure cooldown: its car, if it has one, carries the marker. */
  private cooling = new Map<number, number>();

  constructor() {
    this.group.name = 'cars';
  }

  /** The tickets in cooldown now; each one's car shows the hourglass until it drops out of the list. */
  setCooldowns(markers: readonly CooldownMarker[]): void {
    this.cooling = new Map(markers.map((m) => [m.issue, m.minutesLeft]));
    for (const car of this.cars.values()) this.syncCooldown(car);
  }

  private syncCooldown(car: Car): void {
    const minutes = this.cooling.get(car.ticket);
    if (car.cooldown?.minutes === minutes) return;
    if (car.cooldown) freeCooldownMarker(car.cooldown.object);
    car.cooldown = null;
    if (minutes === undefined) return;
    const object = buildCooldownMarker(car.ticket, minutes);
    object.position.y -= CAR_SIZE.height / 2;
    car.box.add(object);
    car.cooldown = { minutes, object };
  }

  update(states: readonly CarState[]): void {
    const keys = new Set(states.map((s) => s.key));
    for (const [key, car] of [...this.cars]) {
      if (keys.has(key)) continue;
      car.box.removeFromParent();
      freeLabel(car.label);
      if (car.cooldown) freeCooldownMarker(car.cooldown.object);
      this.cars.delete(key);
    }
    for (const state of states) {
      let car = this.cars.get(state.key);
      if (!car) {
        const box = new THREE.Mesh(carGeo, M.wallTop);
        box.name = `car.${state.key}`;
        box.castShadow = true;
        car = { box, label: labelSprite(`#${state.ticket}`), halted: false, ticket: state.ticket, cooldown: null };
        car.label.position.y = LABEL_HEIGHT - CAR_SIZE.height / 2;
        box.add(car.label);
        this.cars.set(state.key, car);
        this.group.add(box);
      }
      if (car.halted !== state.halted) {
        // A halted car turns red and says so; it goes back to grey with its plain label when it moves again.
        car.halted = state.halted;
        car.box.material = state.halted ? M.gaugeRed : M.wallTop;
        car.box.userData.halted = state.halted;
        car.box.remove(car.label);
        freeLabel(car.label);
        car.label = labelSprite(state.halted ? `#${state.ticket} HALT` : `#${state.ticket}`);
        car.label.position.y = LABEL_HEIGHT - CAR_SIZE.height / 2;
        car.box.add(car.label);
      }
      this.syncCooldown(car);
      car.box.position.set(state.x, CAR_SIZE.height / 2, state.z);
      car.box.rotation.y = state.heading;
    }
  }

  get count(): number {
    return this.cars.size;
  }

  dispose(): void {
    for (const car of this.cars.values()) {
      freeLabel(car.label);
      if (car.cooldown) freeCooldownMarker(car.cooldown.object);
    }
    this.group.removeFromParent();
    this.group.clear();
    this.cars.clear();
  }
}
