import { describe, it, expect } from 'vitest';
import type { Agent, AgentActivity, Zone } from '@world/types';
import {
  clutterCount,
  clutterSlot,
  crateSpot,
  CRATE_STACK,
  MAX_CLUTTER,
  poseFor,
  zoneIssue,
} from './visuals';

function agent(over: Partial<Agent>): Agent {
  return {
    id: 'a',
    role: 'worker',
    model: 'm',
    activity: 'idle',
    currentIssue: null,
    contextFill: 0,
    ...over,
  };
}

describe('clutterCount', () => {
  it('gives exact counts at 0%, 30%, 50%, 70% and 100%', () => {
    expect(clutterCount(0)).toBe(0);
    expect(clutterCount(0.3)).toBe(0);
    expect(clutterCount(0.5)).toBe(MAX_CLUTTER / 2);
    expect(clutterCount(0.7)).toBe(MAX_CLUTTER);
    expect(clutterCount(1)).toBe(MAX_CLUTTER);
  });

  it('rises gradually: no jump from 0 to a handful', () => {
    expect(clutterCount(0.31)).toBeLessThanOrEqual(1);
    const step = 0.4 / (MAX_CLUTTER * 4);
    let last = 0;
    for (let i = 0; i <= MAX_CLUTTER * 4; i++) {
      const n = clutterCount(0.3 + i * step);
      expect(n).toBeGreaterThanOrEqual(last);
      expect(n - last).toBeLessThanOrEqual(1);
      last = n;
    }
    expect(last).toBe(MAX_CLUTTER);
  });

  it('passes through every count from 0 to full', () => {
    const seen = new Set<number>();
    for (let f = 0.3; f <= 0.7001; f += 0.001) seen.add(clutterCount(f));
    expect(seen.size).toBe(MAX_CLUTTER + 1);
  });

  it('clamps out-of-range fills', () => {
    expect(clutterCount(-1)).toBe(0);
    expect(clutterCount(5)).toBe(MAX_CLUTTER);
  });
});

describe('clutterSlot', () => {
  it('gives the same positions on every build', () => {
    const build = () => Array.from({ length: MAX_CLUTTER }, (_, i) => clutterSlot(i));
    expect(build()).toEqual(build());
    expect(clutterSlot(5)).not.toEqual(clutterSlot(6));
  });

  it('keeps the first n pieces when going from n to n+1', () => {
    const layout = (n: number) => Array.from({ length: n }, (_, i) => clutterSlot(i));
    for (let n = 0; n < MAX_CLUTTER; n++) {
      expect(layout(n + 1).slice(0, n)).toEqual(layout(n));
    }
  });

  it('does not depend on call order', () => {
    const forward = Array.from({ length: MAX_CLUTTER }, (_, i) => clutterSlot(i));
    const backward = Array.from({ length: MAX_CLUTTER }, (_, i) => clutterSlot(MAX_CLUTTER - 1 - i)).reverse();
    expect(backward).toEqual(forward);
  });
});

describe('poseFor', () => {
  const at = (a: AgentActivity, t: number) => poseFor(a, 'worker', t);

  it('idle is still', () => {
    expect(at('idle', 100)).toEqual(at('idle', 777));
  });

  it('working and walking move over time, deterministically', () => {
    for (const a of ['working', 'walking'] as const) {
      expect(at(a, 100)).not.toEqual(at(a, 350));
      expect(at(a, 100)).toEqual(at(a, 100));
    }
  });

  it('reviewing differs from idle, with the head tilted', () => {
    expect(at('reviewing', 0)).not.toEqual(at('idle', 0));
    expect(at('reviewing', 0).headZ).not.toBe(0);
  });

  it('swings limbs forward and back, and walks with opposite arms and legs', () => {
    const w = at('walking', 150);
    expect(w.leftArm).toBeCloseTo(-w.rightArm);
    expect(w.leftLeg).toBeCloseTo(-w.rightLeg);
    expect(w.leftArm).toBeCloseTo(-w.leftLeg / 0.6 * 0.7);
  });

  it('roles move at their own tempo', () => {
    expect(poseFor('working', 'reviewer', 100)).not.toEqual(poseFor('working', 'worker', 100));
  });

  it('compacting differs from working', () => {
    expect(at('compacting', 0)).not.toEqual(at('working', 0));
  });
});

describe('zoneIssue', () => {
  it('takes the issue from the zone own agents', () => {
    const a: Zone = { id: 'a', agents: [agent({ id: '1', currentIssue: 5, activity: 'working' })] };
    const b: Zone = { id: 'b', agents: [agent({ id: '2' })] };
    expect(zoneIssue(a)).toBe(5);
    expect(zoneIssue(b)).toBeNull();
  });
});

describe('crateSpot', () => {
  it('stacks at most CRATE_STACK high', () => {
    let maxY = 0;
    for (let i = 0; i < 36; i++) maxY = Math.max(maxY, crateSpot(i).y);
    expect(maxY).toBeCloseTo(0.4 + (CRATE_STACK - 1) * 0.8);
  });

  it('gives every crate its own place', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 36; i++) {
      const s = crateSpot(i);
      keys.add(`${s.x.toFixed(2)},${s.y.toFixed(2)},${s.z.toFixed(2)}`);
    }
    expect(keys.size).toBe(36);
  });
});
