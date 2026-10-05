import { describe, it, expect } from 'vitest';
import type { Agent, Zone } from '@world/types';
import {
  detailFor,
  FAR_DISTANCE,
  isLocalModel,
  isVisitor,
  makeRoute,
  pointAt,
  rescueWants,
  settleLatch,
  shownClutter,
  summariseZone,
  sweepTrigger,
  visibleParts,
  VisitTimeline,
  zoneCompacting,
  zoneHandoff,
} from './visits';
import { ZoneMesh } from './zones';

function agent(over: Partial<Agent>): Agent {
  return {
    id: 'a',
    role: 'worker',
    model: 'sonnet',
    activity: 'working',
    currentIssue: 7,
    contextFill: 0.2,
    ...over,
  };
}

function canvas(): HTMLCanvasElement {
  return { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
}

describe('which visitor', () => {
  it('sends a senior engineer for rescue-senior and the chief for rescue-chief', () => {
    const zone: Zone = {
      id: 'z',
      agents: [
        agent({ id: 'w' }),
        agent({ id: 's', role: 'rescue-senior' }),
        agent({ id: 'c', role: 'rescue-chief', model: 'opus' }),
      ],
    };
    expect(rescueWants({ zones: [zone] })).toEqual([
      { key: 'rescue:s', kind: 'senior', zoneId: 'z', agentId: 's' },
      { key: 'rescue:c', kind: 'chief', zoneId: 'z', agentId: 'c' },
    ]);
  });

  it('treats rescues and the crew as visitors, not zone figures', () => {
    expect(isVisitor(agent({ role: 'rescue-senior' }))).toBe(true);
    expect(isVisitor(agent({ role: 'cleaning-crew' }))).toBe(true);
    expect(isVisitor(agent({ role: 'worker' }))).toBe(false);
  });

  it('spots compacting zones and the clipboard handoff for local models only', () => {
    const local: Zone = { id: 'z', agents: [agent({ activity: 'compacting', model: 'qwen3-coder' })] };
    const claude: Zone = { id: 'z', agents: [agent({ activity: 'compacting', model: 'claude-sonnet' })] };
    expect(isLocalModel('qwen3-coder')).toBe(true);
    expect(isLocalModel('opus')).toBe(false);
    expect(zoneCompacting(local)).toBe(true);
    expect(zoneHandoff(local)).toBe(true);
    expect(zoneHandoff(claude)).toBe(false);
    expect(zoneCompacting({ id: 'z', agents: [agent({})] })).toBe(false);
  });
});

describe('when the crew is called', () => {
  const summary = (issue: number | null, clutter: number, compacting = false) => ({ issue, clutter, compacting });

  it('calls a compact sweep when compacting starts, once', () => {
    expect(sweepTrigger(summary(1, 5), summary(1, 5, true))).toBe('compact');
    expect(sweepTrigger(summary(1, 5, true), summary(1, 5, true))).toBeNull();
  });

  it('calls a clear sweep when the issue ends or clutter resets', () => {
    expect(sweepTrigger(summary(1, 5), summary(null, 0))).toBe('clear');
    expect(sweepTrigger(summary(1, 5), summary(1, 0))).toBe('clear');
    expect(sweepTrigger(summary(1, 2), summary(1, 4))).toBeNull();
    expect(sweepTrigger(null, summary(null, 0))).toBeNull();
  });

  it('summarises a zone from its agents', () => {
    const s = summariseZone({ id: 'z', agents: [agent({ contextFill: 0.9, activity: 'compacting' })] });
    expect(s.issue).toBe(7);
    expect(s.clutter).toBeGreaterThan(0);
    expect(s.compacting).toBe(true);
  });
});

describe('clutter during and after a sweep', () => {
  it('clears pieces as the sweep progresses', () => {
    expect(shownClutter(10, null, { base: 10, progress: 0 })).toBe(10);
    expect(shownClutter(10, null, { base: 10, progress: 0.5 })).toBe(5);
    expect(shownClutter(10, null, { base: 10, progress: 1 })).toBe(0);
  });

  it('keeps swept pieces gone until the zone refills, for the same issue only', () => {
    const latch = { issue: 7, count: 10 };
    expect(shownClutter(10, latch, null)).toBe(0);
    expect(shownClutter(12, latch, null)).toBe(2);
    expect(settleLatch(latch, 8, 10)).toBeNull();
    expect(settleLatch(latch, 7, 0)).toBeNull();
    expect(settleLatch(latch, 7, 4)).toEqual({ issue: 7, count: 4 });
  });
});

describe('level of detail', () => {
  it('shows pawns only in transit at Far, full figures and props at Near', () => {
    expect(detailFor(FAR_DISTANCE + 1)).toBe('far');
    expect(detailFor(FAR_DISTANCE - 1)).toBe('near');
    expect(visibleParts('far', 'arriving')).toEqual({ pawn: true, figures: false, props: false });
    expect(visibleParts('far', 'working')).toEqual({ pawn: false, figures: false, props: false });
    expect(visibleParts('near', 'working')).toEqual({ pawn: false, figures: true, props: true });
    expect(visibleParts('near', 'gone')).toEqual({ pawn: false, figures: false, props: false });
  });
});

describe('routes', () => {
  it('follows the points, not a straight line, with headings along each leg', () => {
    const route = makeRoute([
      { x: 0, z: 0 },
      { x: 0, z: 10 },
      { x: 10, z: 10 },
    ]);
    expect(route.length).toBe(20);
    expect(pointAt(route, 5)).toMatchObject({ x: 0, z: 5 });
    expect(pointAt(route, 15)).toMatchObject({ x: 5, z: 10 });
    expect(pointAt(route, 15).heading).toBeCloseTo(Math.PI / 2);
    expect(pointAt(route, 99)).toMatchObject({ x: 10, z: 10 });
    expect(pointAt(route, -1)).toMatchObject({ x: 0, z: 0 });
  });
});

describe('VisitTimeline', () => {
  it('walks out, works, walks back and is gone, by elapsed time', () => {
    const t = new VisitTimeline({ length: 10, speed: () => 5 });
    t.step(1000, true);
    expect(t.phase).toBe('arriving');
    expect(t.s).toBe(5);
    t.step(1000, true);
    expect(t.phase).toBe('working');
    t.step(5000, true);
    expect(t.phase).toBe('working');
    t.step(16, false);
    expect(t.phase).toBe('leaving');
    t.step(1000, false);
    t.step(1000, false);
    expect(t.phase).toBe('gone');
    expect(t.s).toBe(0);
  });

  it('is frame-rate independent', () => {
    const coarse = new VisitTimeline({ length: 100, speed: () => 4 });
    const fine = new VisitTimeline({ length: 100, speed: () => 4 });
    coarse.step(1000, true);
    for (let i = 0; i < 60; i++) fine.step(1000 / 60, true);
    expect(fine.s).toBeCloseTo(coarse.s);
  });

  it('stays to work for the minimum time, reporting progress', () => {
    const t = new VisitTimeline({ length: 1, speed: () => 10, minWorkMs: 1000 });
    t.step(200, false);
    expect(t.phase).toBe('working');
    t.step(500, false);
    expect(t.progress).toBeCloseTo(0.5);
    expect(t.phase).toBe('working');
    t.step(600, false);
    expect(t.phase).toBe('leaving');
    expect(t.progress).toBe(1);
  });

  it('turns back if wanted again while leaving', () => {
    const t = new VisitTimeline({ length: 10, speed: () => 5 });
    t.step(1000, false);
    expect(t.phase).toBe('leaving');
    t.step(16, true);
    expect(t.phase).toBe('arriving');
  });
});

describe('ZoneMesh with a crew on call', () => {
  it('holds a cleared zone until the crew sweeps it clean, then dims', () => {
    const z = new ZoneMesh(canvas);
    z.crewOnCall = true;
    z.update({ id: 'z', agents: [agent({ contextFill: 0.9 })] });
    const before = z.clutterShown;
    expect(before).toBeGreaterThan(0);
    z.update({ id: 'z', agents: [agent({ currentIssue: null, activity: 'idle', contextFill: 0 })] });
    expect(z.takeSweep()).toEqual({ mode: 'clear', handoff: false });
    expect(z.takeSweep()).toBeNull();
    // Still the old issue until the crew finishes.
    expect(z.clutterShown).toBe(before);
    expect(z.isActive).toBe(true);
    z.setSweep({ progress: 0.5, mode: 'clear' });
    expect(z.clutterShown).toBeLessThan(before);
    z.setSweep(null);
    expect(z.clutterShown).toBe(0);
    expect(z.isActive).toBe(false);
  });
});
