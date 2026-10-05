import { describe, it, expect } from 'vitest';
import type { Agent, Zone } from '@world/types';
import { isVisitor, makeRoute, pointAt, visitWants, VisitTimeline, VisitTracker } from './visits';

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

describe('which visitor', () => {
  it('sends a senior for rescue-senior, the chief for rescue-chief and the crew for cleaning-crew', () => {
    const zone: Zone = {
      id: 'z',
      agents: [
        agent({ id: 'w' }),
        agent({ id: 's', role: 'rescue-senior' }),
        agent({ id: 'c', role: 'rescue-chief', model: 'opus' }),
        agent({ id: 'k', role: 'cleaning-crew' }),
      ],
    };
    expect(visitWants({ zones: [zone] })).toEqual([
      { key: 'senior:s', kind: 'senior', zoneId: 'z', agentId: 's' },
      { key: 'chief:c', kind: 'chief', zoneId: 'z', agentId: 'c' },
      { key: 'crew:k', kind: 'crew', zoneId: 'z', agentId: 'k' },
    ]);
  });

  it('treats rescues and the crew as visitors, not zone figures', () => {
    expect(isVisitor(agent({ role: 'rescue-senior' }))).toBe(true);
    expect(isVisitor(agent({ role: 'cleaning-crew' }))).toBe(true);
    expect(isVisitor(agent({ role: 'worker' }))).toBe(false);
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

  it('turns back if wanted again while leaving', () => {
    const t = new VisitTimeline({ length: 10, speed: () => 5 });
    t.step(1000, false);
    expect(t.phase).toBe('leaving');
    t.step(16, true);
    expect(t.phase).toBe('arriving');
  });
});

describe('VisitTracker', () => {
  const route = makeRoute([
    { x: 0, z: 0 },
    { x: 0, z: 10 },
    { x: 10, z: 10 },
  ]);
  const zoneWith = (...roles: Agent['role'][]): { zones: Zone[] } => ({
    zones: [{ id: 'z', agents: roles.map((role, i) => agent({ id: `a${i}`, role })) }],
  });
  const tracker = () => new VisitTracker((id) => (id === 'z' ? route : null));

  it('maps rescue and crew agents to visits, ignoring workers', () => {
    const t = tracker();
    t.sync(zoneWith('worker', 'rescue-senior', 'rescue-chief', 'cleaning-crew'));
    expect(t.states().map((s) => s.kind)).toEqual(['senior', 'chief', 'crew']);
  });

  it('goes out along the route, works, comes back and ends', () => {
    const t = tracker();
    t.sync(zoneWith('rescue-senior'));
    t.step(1000);
    expect(t.states()[0]).toMatchObject({ phase: 'arriving', x: 0, z: 4.5 });
    t.step(10000);
    expect(t.states()[0]).toMatchObject({ phase: 'working', x: 10, z: 10 });
    t.sync(zoneWith());
    t.step(16);
    expect(t.states()[0]?.phase).toBe('leaving');
    t.step(10000);
    expect(t.states()).toEqual([]);
  });

  it('depends on elapsed time only, and stays on the route legs', () => {
    const coarse = tracker();
    const fine = tracker();
    coarse.sync(zoneWith('cleaning-crew'));
    fine.sync(zoneWith('cleaning-crew'));
    coarse.step(3000);
    for (let i = 0; i < 180; i++) fine.step(1000 / 60);
    const a = coarse.states()[0];
    const b = fine.states()[0];
    expect(b?.x).toBeCloseTo(a?.x ?? NaN);
    expect(b?.z).toBeCloseTo(a?.z ?? NaN);
    // 12 units along a (0,0) -> (0,10) -> (10,10) route: on the second leg, never the diagonal.
    expect(a?.z).toBeCloseTo(10);
    expect(a?.x).toBeCloseTo(2);
  });
});
