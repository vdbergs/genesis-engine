/**
 * Greybox check bays: three grey slabs in a row with the queue of waiting cars in front of them.
 * Cars ease from their queue spot into a bay, so a freed bay refills smoothly. Boxes on shared
 * geometry and palette materials, so nothing is freed per car.
 *
 * A bay is one group (the legend's "check bay"); a car that holds it is that group's child, and
 * a car still waiting is a child of the yard (the legend's "check queue").
 */
import * as THREE from 'three';
import { CHECK_BAYS, CHECK_QUEUE_CAP, type CheckBaysView } from '../check-bays';
import { tagEntity } from '../entities';
import { CHECK_BAY_PITCH, CHECK_BAY_Z, CHECK_QUEUE_PITCH, CHECK_QUEUE_Z } from '../town';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

/** How fast a car closes on its spot: the gap shrinks to 1/e of itself in this many ms. */
const EASE_MS = 180;

const bayPosition = (i: number): { x: number; z: number } => ({ x: (i - (CHECK_BAYS - 1) / 2) * CHECK_BAY_PITCH, z: CHECK_BAY_Z });
const queuePosition = (j: number): { x: number; z: number } => ({ x: 0, z: CHECK_QUEUE_Z + j * CHECK_QUEUE_PITCH });

/** A car's place in yard coordinates; `x` and `z` ease towards its target. */
interface Car {
  object: THREE.Group;
  x: number;
  z: number;
}

interface Target {
  x: number;
  z: number;
  /** The bay it holds, or null while it waits. */
  bay: number | null;
  shown: boolean;
}

function buildCar(id: number): THREE.Group {
  const object = new THREE.Group();
  object.name = `check-car-${id}`;
  object.add(
    piece(`check-car-${id}.body`, geo.box, M.furniture, [1.8, 0.8, 3.2], [0, 0.6, 0]),
    piece(`check-car-${id}.cabin`, geo.box, M.wall, [1.6, 0.6, 1.6], [0, 1.3, -0.2]),
  );
  return object;
}

export class CheckBaysMesh {
  /** Placed by the manager at the check yard's centre and yaw. */
  readonly group = new THREE.Group();
  private readonly bays: THREE.Group[] = [];
  private readonly cars = new Map<number, Car>();

  constructor() {
    this.group.name = 'check-yard';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    for (let i = 0; i < CHECK_BAYS; i++) {
      const { x, z } = bayPosition(i);
      const bay = tagEntity(new THREE.Group(), 'check-bay');
      bay.name = `check-bay-${i}`;
      bay.position.set(x, 0, z);
      bay.add(piece(`check-bay-${i}.slab`, geo.box, M.road, [4.4, 0.1, 7], [0, 0.05, 0]));
      this.bays.push(bay);
      this.group.add(bay);
    }
  }

  /** Where the yard stands: its centre and the angle of its local +z from world +z. */
  place(x: number, z: number, yaw: number): void {
    this.group.visible = true;
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
  }

  /** Move every car towards its bay or queue spot by `dtMs`; cars gone from the view leave. */
  update(view: CheckBaysView, dtMs: number): void {
    const targets = new Map<number, Target>();
    view.bays.forEach((car, i) => car && targets.set(car.id, { ...bayPosition(i), bay: i, shown: true }));
    view.queue.forEach((car, j) =>
      targets.set(car.id, { ...queuePosition(Math.min(j, CHECK_QUEUE_CAP - 1)), bay: null, shown: j < CHECK_QUEUE_CAP }),
    );
    for (const [id, car] of this.cars) {
      if (targets.has(id)) continue;
      car.object.removeFromParent();
      this.cars.delete(id);
    }
    const k = 1 - Math.exp(-Math.max(0, dtMs) / EASE_MS);
    for (const [id, target] of targets) {
      let car = this.cars.get(id);
      if (!car) {
        // A new car drives in from the end of the queue.
        car = { object: buildCar(id), ...queuePosition(CHECK_QUEUE_CAP) };
        this.cars.set(id, car);
      }
      car.x += (target.x - car.x) * k;
      car.z += (target.z - car.z) * k;
      // A car holding a bay is that bay's child, so it is counted with the bay; its spot is still the yard's.
      const parent = target.bay === null ? this.group : this.bays[target.bay]!;
      const origin = target.bay === null ? { x: 0, z: 0 } : bayPosition(target.bay);
      if (car.object.parent !== parent) parent.add(car.object);
      car.object.position.set(car.x - origin.x, 0, car.z - origin.z);
      car.object.visible = target.shown;
      if (target.bay === null) tagEntity(car.object, 'check-queue');
      else delete car.object.userData.entityType;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.cars.clear();
  }
}
