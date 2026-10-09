import { describe, expect, it } from 'vitest';
import { HELD_LANE_CAP, heldLaneView } from './held-lane';
import { HeldLaneMesh } from './greybox/held-lane';

const held = (n: number) => Array.from({ length: n }, (_, i) => ({ ticket: i + 1, blocker: 100 }));

describe('held lane view', () => {
  it('keeps the order and caps the cars drawn, counting the rest as overflow', () => {
    const view = heldLaneView(held(HELD_LANE_CAP + 2));
    expect(view.cars.map((c) => c.ticket)).toEqual([1, 2, 3, 4, 5]);
    expect(view.overflow).toBe(2);
  });
});

describe('held lane mesh', () => {
  it('parks a tagged car per held ticket and drives a released car off', () => {
    const lane = new HeldLaneMesh();
    lane.setHeld(held(3));
    expect(lane.parked).toEqual([1, 2, 3]);
    expect(lane.group.getObjectByName('held-car-2')?.userData.entityType).toBe('marker.held');
    expect(lane.group.getObjectByName('label.waiting on files')?.visible).toBe(true);

    lane.setHeld(held(3).slice(1));
    expect(lane.parked).toEqual([2, 3]);
    lane.update(500);
    expect(lane.group.getObjectByName('held-car-1')?.position.x).toBeGreaterThan(0);
    lane.update(10_000);
    expect(lane.group.getObjectByName('held-car-1')).toBeUndefined();

    lane.setHeld([]);
    expect(lane.group.getObjectByName('label.waiting on files')).toBeUndefined();
  });
});
