/**
 * World layout: deterministic, overlap-free placement of factories around HQ.
 *
 * Factories sit in fixed slots on concentric rings around HQ (at the origin).
 * Slot positions never depend on how many factories there are, and a factory
 * that already has a slot keeps it, so buildings don't jump when another
 * factory is added or removed. A new factory takes the innermost ring with a
 * free slot, starting at the slot its id hashes to and probing round the ring.
 */

/** Position in 3D space; y is up and buildings stand on y = 0. */
export interface Position {
  x: number;
  y: number;
  z: number;
}

/** Placement of a factory. */
export interface FactoryPlacement {
  factoryId: string;
  slot: number;
  position: Position;
}

/** Radius of the innermost ring; clears the HQ plinth with room for a path. */
export const FIRST_RING_RADIUS = 30;
/** Distance between rings. */
export const RING_GAP = 18;
const FIRST_RING_SLOTS = 10;
const SLOTS_ADDED_PER_RING = 4;

/** Number of slots on ring `ring` (0 = innermost). */
export function ringSlots(ring: number): number {
  return FIRST_RING_SLOTS + SLOTS_ADDED_PER_RING * ring;
}

/** Ring index and index within the ring for a global slot number. */
function ringOf(slot: number): { ring: number; index: number } {
  let ring = 0;
  let index = slot;
  while (index >= ringSlots(ring)) {
    index -= ringSlots(ring);
    ring++;
  }
  return { ring, index };
}

/** World position of a global slot number. Odd rings are offset half a slot. */
export function slotPosition(slot: number): Position {
  const { ring, index } = ringOf(slot);
  const radius = FIRST_RING_RADIUS + RING_GAP * ring;
  const angle = ((index + (ring % 2) * 0.5) / ringSlots(ring)) * Math.PI * 2;
  return { x: Math.cos(angle) * radius, y: 0, z: Math.sin(angle) * radius };
}

/** FNV-1a hash of a string as an unsigned 32-bit integer. */
export function hashId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Assign every factory id a slot. Ids found in `previous` keep their slot; new
 * ids are placed in sorted order so the result depends only on the set of ids
 * (and the previous assignment), not on the order they arrive in.
 */
export function assignSlots(
  ids: readonly string[],
  previous: ReadonlyMap<string, number> = new Map(),
): Map<string, number> {
  const wanted = new Set(ids);
  const result = new Map<string, number>();
  const taken = new Set<number>();
  for (const [id, slot] of previous) {
    if (wanted.has(id) && !taken.has(slot)) {
      result.set(id, slot);
      taken.add(slot);
    }
  }
  const fresh = [...wanted].filter((id) => !result.has(id)).sort();
  for (const id of fresh) {
    const slot = freeSlotFor(id, taken);
    result.set(id, slot);
    taken.add(slot);
  }
  return result;
}

function freeSlotFor(id: string, taken: ReadonlySet<number>): number {
  const hash = hashId(id);
  for (let ring = 0, first = 0; ; first += ringSlots(ring), ring++) {
    const size = ringSlots(ring);
    for (let step = 0; step < size; step++) {
      const slot = first + ((hash + step) % size);
      if (!taken.has(slot)) return slot;
    }
  }
}

/** Placements for `ids`, keeping slots from `previous` where possible. */
export function placeFactories(
  ids: readonly string[],
  previous: ReadonlyMap<string, number> = new Map(),
): FactoryPlacement[] {
  const slots = assignSlots(ids, previous);
  return [...slots].map(([factoryId, slot]) => ({
    factoryId,
    slot,
    position: slotPosition(slot),
  }));
}

/** True if two positions are closer than `minDist`. */
export function positionsOverlap(pos1: Position, pos2: Position, minDist: number): boolean {
  const dx = pos1.x - pos2.x;
  const dy = pos1.y - pos2.y;
  const dz = pos1.z - pos2.z;
  return dx * dx + dy * dy + dz * dz < minDist * minDist;
}
