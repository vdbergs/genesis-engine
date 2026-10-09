import { describe, expect, it } from 'vitest';
import { LayaDesk, type LayaDecisionChange } from './laya-desk';
import { ENTITY_REGISTRY } from './entities';
import { legendCounts } from './legend-counts';
import { seededTown } from './legend-fixture';
import { distanceToSegment, footprintsOverlap, planTown } from './town';
import { placeFactories } from './layout';
import { ROAD_WIDTH } from './roads';

const decision = (over: Partial<LayaDecisionChange> = {}): LayaDecisionChange => ({
  factory: 'f',
  issue: 1,
  role: 'triage',
  fallback: false,
  timestamp: 1,
  ...over,
});

describe('LayaDesk', () => {
  it('raises the local counter and records the last decision type', () => {
    const desk = new LayaDesk();
    desk.apply(decision({ role: 'routing' }));
    expect(desk.view()).toMatchObject({ local: 1, fallbacks: 0, lastRole: 'routing', lastFallback: false });
  });

  it('raises the fallback counter', () => {
    const desk = new LayaDesk();
    desk.apply(decision({ role: 'pass_fail', fallback: true }));
    expect(desk.view()).toMatchObject({ local: 0, fallbacks: 1, lastRole: 'pass_fail', lastFallback: true });
  });

  it('counts a repeated decision once, and two tickets at the same millisecond twice', () => {
    const desk = new LayaDesk();
    desk.apply(decision());
    desk.apply(decision());
    desk.apply(decision({ issue: 2 }));
    expect(desk.view().local).toBe(2);
  });

  it('counts history without a flash', () => {
    const desk = new LayaDesk();
    desk.apply(decision(), false);
    expect(desk.view()).toMatchObject({ local: 1, flashes: 0 });
  });
});

describe('Laya desk in the town', () => {
  const live = { kind: 'laya_decision', factory: 'f', issue: 1, role: 'triage', fallback: true, timestamp: 5 } as const;

  it('counts a fallback live and from history alike', () => {
    const a = seededTown().world;
    a.handleEvent(live);
    const b = seededTown().world;
    b.handleEvent(live, 0, true);
    expect(a.layaDesk).toMatchObject({ fallbacks: 1, flashes: 1 });
    expect(b.layaDesk).toMatchObject({ fallbacks: 1, flashes: 0 });
  });

  it('lists the desk and both flash styles in the legend', () => {
    const counts = legendCounts(seededTown().world.legendInput());
    for (const type of ['laya-desk', 'laya-desk.local', 'laya-desk.fallback'] as const) {
      expect(ENTITY_REGISTRY[type].name).toBeTruthy();
      expect(counts[type]).toBe(1);
    }
  });

  it('puts the desk beside HQ, clear of everything else', () => {
    const plan = planTown(placeFactories(['a', 'b', 'c']));
    const { layaDesk: desk } = plan;
    expect(Math.hypot(desk.centre.x - plan.hq.centre.x, desk.centre.z - plan.hq.centre.z)).toBeLessThan(plan.hq.halfWidth + 30);
    const others = [plan.hq, plan.airfield.warehouse, plan.airfield.strip, plan.checkYard, ...plan.factories.map((f) => f.footprint)];
    for (const o of others) expect(footprintsOverlap(desk, o)).toBe(false);
    for (const r of plan.roads) expect(distanceToSegment(desk.centre, r.from, r.to)).toBeGreaterThan(ROAD_WIDTH / 2 + desk.halfWidth);
  });
});
