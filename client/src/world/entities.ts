/**
 * The entity registry: every kind of greybox piece the town spawns, with the name and one-line
 * meaning the legend shows. Pieces are tagged with their type (`tagEntity`) on their root, so the
 * legend can find and highlight them and a test can tell a spawned piece nobody described.
 */
import type * as THREE from 'three';

export interface EntityEntry {
  name: string;
  meaning: string;
}

export const ENTITY_REGISTRY = {
  hq: { name: 'HQ', meaning: 'The headquarters: the CEO, the fuel gauge, the status sign and the baler.' },
  factory: { name: 'Factory', meaning: 'One repository; its rooms are the zones where agents work.' },
  road: { name: 'Road', meaning: 'The road between HQ and a factory that workers and visitors use.' },
  car: { name: 'Car', meaning: 'A rescue chief driving to a factory to take over a stuck issue.' },
  worker: { name: 'Worker', meaning: 'A person walking between HQ and a factory for a ticket in progress.' },
  agent: { name: 'Agent', meaning: 'An AI agent at a desk in a factory, working on its issue.' },
  warehouse: { name: 'Warehouse', meaning: 'Where merged tickets wait for the next flight.' },
  crate: { name: 'Crate', meaning: 'One ticket, waiting in the warehouse or loaded on the plane.' },
  airstrip: { name: 'Airstrip', meaning: 'The strip the plane takes off from with the shipped tickets.' },
  plane: { name: 'Plane', meaning: 'Carries the crates away on a flight; away while in the air.' },
  'review-crate': { name: 'Review crate', meaning: 'A pull request waiting at a factory dock for review.' },
  'check-bay': { name: 'Check bay', meaning: 'One of the 3 slots for full checks; a car parked in it is a ticket being checked.' },
  'check-queue': { name: 'Check queue', meaning: 'A ticket waiting for a free check bay, in the order it queued.' },
  'marker.needs-you': { name: 'Needs-you marker', meaning: 'A pulsing halo: this factory is waiting on you.' },
  'marker.fuel-limit': { name: 'Fuel limit ring', meaning: 'The usage limit on the fuel gauge.' },
  'marker.warehouse-overflow': {
    name: 'Overflow sign',
    meaning: 'More tickets are waiting than the warehouse can show.',
  },
  'marker.countdown': {
    name: 'Next-flight countdown',
    meaning: 'Time until the next plane leaves, and how many crates it will carry.',
  },
  'marker.drain-gate': {
    name: 'Drain gate',
    meaning: 'A striped barrier across HQ\'s gate: a drain is on, no new work starts and running tickets finish.',
  },
  'marker.plane-grounded': {
    name: 'Grounded sign',
    meaning: 'The last flight was grounded; it stays until the next one.',
  },
} as const satisfies Record<string, EntityEntry>;

export type EntityType = keyof typeof ENTITY_REGISTRY;

export const ENTITY_TYPES = Object.keys(ENTITY_REGISTRY) as EntityType[];

/** Mark `obj` (and everything under it, unless tagged itself) as an entity of `type`. */
export function tagEntity<T extends THREE.Object3D>(obj: T, type: EntityType): T {
  obj.userData.entityType = type;
  return obj;
}

/** The type of the nearest tagged object at or above `obj`, if any. */
export function entityTypeOf(obj: THREE.Object3D): string | undefined {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    const type = o.userData.entityType as string | undefined;
    if (type) return type;
  }
  return undefined;
}

/** The types with no registry entry, or an entry without a name or meaning. */
export function missingEntries(
  types: Iterable<string>,
  registry: Readonly<Record<string, Partial<EntityEntry>>>,
): string[] {
  return [...new Set(types)].filter((t) => !registry[t]?.name?.trim() || !registry[t]?.meaning?.trim());
}
