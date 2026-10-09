/**
 * World layout: deterministic, overlap-free placement of factories around HQ.
 *
 * Factories sit in fixed slots on a grid north of HQ (at the origin), facing
 * it, so the default camera (south-east of HQ) sees their fronts and signs.
 * Slot positions never depend on how many factories there are, and a factory
 * that already has a slot keeps it, so buildings don't jump when another
 * factory is added or removed. A new factory takes the first row with a free
 * slot, starting at the column its id hashes to and probing along the row;
 * the grid grows by adding rows.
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

/** Slots per grid row; fixed, so a slot's position never depends on the line count. */
export const GRID_COLUMNS = 6;
/** Distance between neighbouring slot centres along a row (x) and between rows (z). */
export const GRID_PITCH_X = 22;
export const GRID_PITCH_Z = 22;
/** Where row 0 stands: north of HQ and Gate A; further rows step north (-z). */
export const GRID_FIRST_ROW_Z = -40;

/** World position of a global slot number: a row-major grid centred on x = 0. */
export function slotPosition(slot: number): Position {
  const column = slot % GRID_COLUMNS;
  const row = Math.floor(slot / GRID_COLUMNS);
  return {
    x: (column - (GRID_COLUMNS - 1) / 2) * GRID_PITCH_X,
    y: 0,
    z: GRID_FIRST_ROW_Z - row * GRID_PITCH_Z,
  };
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
  const start = hashId(id) % GRID_COLUMNS;
  for (let row = 0; ; row++) {
    for (let step = 0; step < GRID_COLUMNS; step++) {
      const slot = row * GRID_COLUMNS + ((start + step) % GRID_COLUMNS);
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
