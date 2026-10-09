import { describe, it, expect } from 'vitest';
import { buildTownLayout } from '@world/town-layout';
import { buildTownDecor } from './town-decor';

describe('greybox town decor', () => {
  it('labels HQ, warehouse and airstrip, and draws a road strip per spoke', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2']);
    const decor = buildTownDecor(layout, new Set(['a/f1', 'a/f2']));
    expect(decor.labels).toEqual(expect.arrayContaining(['HQ', 'Warehouse', 'Airstrip']));
    expect(decor.slots).toBe(0);
    expect(decor.roads).toBeGreaterThan(0);
    decor.dispose();
  });

  it('draws a labelled grey block for each factory without a building', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3']);
    const decor = buildTownDecor(layout, new Set());
    expect(decor.slots).toBe(3);
    expect(decor.group.getObjectByName('slot.a/f1')).toBeDefined();
    // Every road but those of the gates, the lot and the plots, which are not drawn yet.
    const undrawn = new Set(layout.buildings.filter((b) => ['gate', 'parking', 'plot'].includes(b.type)).map((b) => b.id));
    expect(decor.roads).toBe(layout.roads.filter((r) => !undrawn.has(r.from)).length);
    expect(decor.roads).toBe(5);
    decor.dispose();
  });
});
