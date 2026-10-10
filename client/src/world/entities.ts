/**
 * The entity registry: every kind of greybox piece the town spawns, with the name and one-line
 * meaning the legend shows. Pieces are tagged with their type (`tagEntity`) on their root, so the
 * legend can find and highlight them and a test can tell a spawned piece nobody described.
 */
import type * as THREE from 'three';
import type { NeedsYouReason } from './markers';

export interface EntityEntry {
  name: string;
  meaning: string;
}

/** The text label a needs-you marker shows, per reason code. */
const NEEDS_YOU_REASON_ENTRIES: Record<`marker.needs-you.${NeedsYouReason}`, EntityEntry> = {
  'marker.needs-you.unknown': { name: 'Needs you: unknown', meaning: 'The label when the reason was not recorded.' },
  'marker.needs-you.rounds-exhausted': {
    name: 'Needs you: rounds-exhausted',
    meaning: 'The ticket used up its rounds without passing.',
  },
  'marker.needs-you.approval': { name: 'Needs you: approval', meaning: 'The ticket waits for your approval.' },
  'marker.needs-you.conflict': {
    name: 'Needs you: conflict',
    meaning: 'The ticket conflicts with main and needs a decision.',
  },
  'marker.needs-you.drift': { name: 'Needs you: drift', meaning: 'Main moved under the ticket and it could not be redone.' },
  'marker.needs-you.owner-review': {
    name: 'Needs you: owner-review',
    meaning: 'The line waits for you to answer a review request.',
  },
};

export const ENTITY_REGISTRY = {
  hq: { name: 'HQ', meaning: 'The headquarters: the CEO, the fuel gauge, the status sign and the baler.' },
  factory: { name: 'Factory', meaning: 'One repository; its rooms are the zones where agents work.' },
  road: { name: 'Road', meaning: 'A street, driveway or footpath; cars and workers move only along these.' },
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
  'laya-desk': {
    name: 'Laya desk',
    meaning: 'Beside HQ: counts Laya\'s local decisions (L) and cloud fallbacks (C), and labels the last decision type.',
  },
  'laya-desk.local': { name: 'Laya local lamp', meaning: 'A green round lamp that pulses when Laya made a decision herself.' },
  'laya-desk.fallback': {
    name: 'Laya fallback lamp',
    meaning: 'An amber square lamp that pulses when a decision fell back to the cloud model.',
  },
  'recycling-yard': {
    name: 'Recycling yard',
    meaning: 'South of HQ: a figure carries each rejected proposal here in a box; at 5 a dumpster truck empties the bin.',
  },

  'qa-lab': { name: 'QA lab', meaning: 'Where a tester checks a ticket on a screen; its car stops here while QA runs.' },
  archive: { name: 'Archive', meaning: 'Where old tickets are kept: a truck brings one box per archived ticket, and the sign counts them all.' },
  'art-room': { name: 'Art room', meaning: 'Where the artist works at a desk on a design a line asked for; a truck delivers it.' },
  canteen: { name: 'Canteen', meaning: 'Where the staff eat during the lunch break: each worker walks here when its ticket finishes, and back when the break ends.' },
  'marker.needs-you': { name: 'Needs-you marker', meaning: 'A pulsing halo: this factory is waiting on you.' },
  'marker.round-badge': { name: 'Round badge', meaning: "R<n> on a busy line's sign: the worker round its ticket is on." },
  'marker.round-warning': {
    name: 'Round 3+ warning',
    meaning: 'An amber round badge: the ticket is on round 3 or later, a slow one.',
  },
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
    name: 'Lunch break gate',
    meaning: 'A striped barrier across HQ\'s gate: a lunch break is on, nothing new starts and running tickets finish.',
  },
  'marker.held': {
    name: 'Waiting on files',
    meaning: "Grey cars at HQ's gate: tickets held back because a running ticket is working on the same files.",
  },
  'marker.cooldown': {
    name: 'Failure cooldown',
    meaning: "A grey hourglass over a ticket's car with the minutes left: the ticket failed and waits out its cooldown before it may run again.",
  },
  'marker.stalled': {
    name: 'Stalled line',
    meaning: "A grey 'Stalled' plate on a line's own sign (not at HQ): the Foreman found no activity on its ticket; it clears when work resumes or the ticket leaves.",
  },
  'marker.headroom-down': {
    name: 'Headroom down',
    meaning: 'A red beacon over HQ with the running downtime: the proxy is down and cloud-bound cars halt until it is back.',
  },
  'marker.restart-due': {
    name: 'Restart due sign',
    meaning: "A grey sign beside HQ's entrance with the number of waiting commits: Genesis's own code changed and a restart is due.",
  },
  'marker.plane-grounded': {
    name: 'Grounded sign',
    meaning: 'The last flight was grounded; it stays until the next one.',
  },
  'marker.flight-skipped': {
    name: 'Skipped flight',
    meaning: 'The last flight had nothing to carry and was skipped; the plane stays parked until the next flight.',
  },
  ...NEEDS_YOU_REASON_ENTRIES,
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
