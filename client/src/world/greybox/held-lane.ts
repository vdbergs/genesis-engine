/**
 * Greybox waiting lane at HQ's gate: a grey car per ticket the file-overlap scheduler holds back,
 * parked in a row with one "waiting on files" label over the lane. A released car drives off
 * along the lane (+x, out past the gate) and is removed.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { heldLaneView, type HeldTicket } from '../held-lane';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';
import { labelSprite } from './town-decor';

const LABEL = 'waiting on files';
const PITCH = 3.6;
/** Metres per second a released car drives off, and how far before it is removed. */
const DRIVE_SPEED = 14;
const DRIVE_DISTANCE = 40;

interface Car {
  object: THREE.Group;
  /** Distance driven off so far; null while parked. */
  leaving: number | null;
}

function buildCar(ticket: number): THREE.Group {
  const object = new THREE.Group();
  object.name = `held-car-${ticket}`;
  object.add(
    piece(`held-car-${ticket}.body`, geo.box, M.furniture, [1.8, 0.8, 3.2], [0, 0.6, 0]),
    piece(`held-car-${ticket}.cabin`, geo.box, M.wall, [1.6, 0.6, 1.6], [0, 1.3, -0.2]),
  );
  tagEntity(object, 'marker.held');
  return object;
}

export class HeldLaneMesh {
  /** Placed by the owner beside HQ's gate. */
  readonly group = new THREE.Group();
  private readonly cars = new Map<number, Car>();
  private readonly label: THREE.Sprite;

  constructor() {
    this.group.name = 'held-lane';
    this.label = labelSprite(LABEL);
    this.label.position.set(0, 4.5, 0);
  }

  setHeld(held: readonly HeldTicket[]): void {
    const { cars: shown } = heldLaneView(held);
    const ids = new Set(shown.map((h) => h.ticket));
    for (const [ticket, car] of this.cars) {
      if (!ids.has(ticket) && car.leaving === null) car.leaving = 0;
    }
    shown.forEach((h, i) => {
      let car = this.cars.get(h.ticket);
      if (!car) {
        car = { object: buildCar(h.ticket), leaving: null };
        this.cars.set(h.ticket, car);
        this.group.add(car.object);
      }
      car.leaving = null;
      car.object.position.set(0, 0, i * PITCH);
    });
    // The label rides on the front car, so it is counted with it.
    const front = shown[0] && this.cars.get(shown[0].ticket);
    if (front) front.object.add(this.label);
    else this.label.removeFromParent();
  }

  update(dtMs: number): void {
    for (const [ticket, car] of this.cars) {
      if (car.leaving === null) continue;
      car.leaving += (Math.max(0, dtMs) / 1000) * DRIVE_SPEED;
      car.object.position.x = car.leaving;
      if (car.leaving < DRIVE_DISTANCE) continue;
      car.object.removeFromParent();
      this.cars.delete(ticket);
    }
  }

  /** Cars parked in the lane now (not those driving off), for QA. */
  get parked(): number[] {
    return [...this.cars].filter(([, c]) => c.leaving === null).map(([t]) => t);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.cars.clear();
  }
}
