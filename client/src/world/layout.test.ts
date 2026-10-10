import { describe, it, expect } from 'vitest';
import {
  assignSlots,
  GRID_COLUMNS,
  hashId,
  placeFactories,
  positionsOverlap,
  slotPosition,
} from './layout';
import { HQ_FOOTPRINT, planTown } from './town';

/** Buildings are 6 units wide; keep at least this much between centres. */
const MIN_SPACING = 8;

const ids = (prefix: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}/repo-${i}`);

function minPairwiseDistance(positions: { x: number; y: number; z: number }[]): number {
  let min = Infinity;
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i];
      const b = positions[j];
      min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  return min;
}

describe('slotPosition', () => {
  it('puts the first row on the ground, level and GRID_COLUMNS wide', () => {
    const row = Array.from({ length: GRID_COLUMNS }, (_, slot) => slotPosition(slot));
    for (const p of row) expect(p.y).toBe(0);
    expect(new Set(row.map((p) => p.z)).size).toBe(1);
    expect(new Set(row.map((p) => p.x)).size).toBe(GRID_COLUMNS);
    // Lines 5-8 stand south of Lines 1-4; further rows go north of them.
    expect(slotPosition(GRID_COLUMNS).z).toBeGreaterThan(row[0]!.z);
    expect(slotPosition(2 * GRID_COLUMNS).z).toBeLessThan(row[0]!.z);
  });

  it('keeps every slot at least MIN_SPACING from every other and from HQ', () => {
    const positions = Array.from({ length: 60 }, (_, s) => slotPosition(s));
    expect(minPairwiseDistance(positions)).toBeGreaterThanOrEqual(MIN_SPACING);
    // HQ stands on the south-west corner of the town.
    for (const p of positions) expect(Math.hypot(p.x + 75.9, p.z - 41.4)).toBeGreaterThan(20);
  });
});

describe('assignSlots', () => {
  it('is independent of input order', () => {
    const set = ids('owner', 12);
    const a = assignSlots(set);
    const b = assignSlots([...set].reverse());
    expect([...a].sort()).toEqual([...b].sort());
  });

  it('gives every id a distinct slot', () => {
    const slots = assignSlots(ids('owner', 20));
    expect(new Set(slots.values()).size).toBe(20);
  });

  it('fills the first row before the next one', () => {
    const slots = assignSlots(ids('owner', GRID_COLUMNS));
    for (const slot of slots.values()) expect(slot).toBeLessThan(GRID_COLUMNS);
  });

  it('keeps existing slots when a factory is added', () => {
    const before = assignSlots(ids('owner', 9));
    const after = assignSlots([...ids('owner', 9), 'owner/newcomer'], before);
    for (const [id, slot] of before) expect(after.get(id)).toBe(slot);
  });

  it('keeps remaining slots when a factory is removed', () => {
    const before = assignSlots(ids('owner', 10));
    const remaining = ids('owner', 10).filter((id) => id !== 'owner/repo-3');
    const after = assignSlots(remaining, before);
    expect(after.has('owner/repo-3')).toBe(false);
    for (const id of remaining) expect(after.get(id)).toBe(before.get(id));
  });

  it('reuses a freed slot for a later factory', () => {
    const before = assignSlots(ids('owner', GRID_COLUMNS));
    const remaining = ids('owner', GRID_COLUMNS).slice(1);
    const after = assignSlots([...remaining, 'owner/late'], assignSlots(remaining, before));
    expect(after.get('owner/late')).toBe(before.get('owner/repo-0'));
  });
});

describe('placeFactories', () => {
  it('returns one placement per id', () => {
    const placements = placeFactories(ids('owner', 5));
    expect(placements.map((p) => p.factoryId).sort()).toEqual(ids('owner', 5).sort());
  });

  it('never overlaps for any set of up to 20 factories', () => {
    // Many different id sets, so hash collisions between ids are exercised.
    for (let trial = 0; trial < 300; trial++) {
      const n = 1 + (trial % 20);
      const set = Array.from({ length: n }, (_, i) => `org-${trial}/${hashId(`${trial}:${i}`)}`);
      const positions = placeFactories(set).map((p) => p.position);
      for (let i = 0; i < positions.length; i++) {
        for (let j = i + 1; j < positions.length; j++) {
          expect(positionsOverlap(positions[i], positions[j], MIN_SPACING)).toBe(false);
        }
      }
    }
  });

  it('stays overlap-free while factories come and go', () => {
    let previous = new Map<string, number>();
    const live = new Set<string>();
    for (let step = 0; step < 200; step++) {
      const id = `churn/${hashId(String(step)) % 30}`;
      if (live.has(id)) live.delete(id);
      else if (live.size < 20) live.add(id);
      const placements = placeFactories([...live], previous);
      for (const p of placements) {
        if (previous.has(p.factoryId)) expect(p.slot).toBe(previous.get(p.factoryId));
      }
      if (placements.length > 1) {
        expect(minPairwiseDistance(placements.map((p) => p.position))).toBeGreaterThanOrEqual(
          MIN_SPACING,
        );
      }
      previous = new Map(placements.map((p) => [p.factoryId, p.slot]));
    }
  });
});

describe('positionsOverlap', () => {
  it('compares distance against minDist', () => {
    const origin = { x: 0, y: 0, z: 0 };
    expect(positionsOverlap(origin, { x: 3, y: 0, z: 4 }, 5.01)).toBe(true);
    expect(positionsOverlap(origin, { x: 3, y: 0, z: 4 }, 5)).toBe(false);
  });
});

describe('Town v2 layout lock', () => {
  it('keeps every building, street, stop sign, driveway and parking position as approved', () => {
    const placements = Array.from({ length: 8 }, (_, slot) => ({
      factoryId: `lock/line-${slot + 1}`,
      slot,
      position: slotPosition(slot),
    }));
    const plan = planTown(placements);
    expect({ hq: HQ_FOOTPRINT, slots: placements.map((p) => p.position), plan }).toMatchSnapshot();
  });
});
