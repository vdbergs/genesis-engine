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
  it('is zero up to 30% and starts building from there', () => {
    expect(clutterCount(0)).toBe(0);
    expect(clutterCount(0.3)).toBe(0);
    expect(clutterCount(0.32)).toBeLessThanOrEqual(1);
    expect(clutterCount(0.4)).toBeGreaterThan(0);
  });

  it('grows monotonically and is full at 70%', () => {
    let last = 0;
    for (let f = 0.3; f <= 0.7; f += 0.01) {
      const n = clutterCount(f);
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    expect(clutterCount(0.7)).toBe(MAX_CLUTTER);
    expect(clutterCount(1)).toBe(MAX_CLUTTER);
  });

  it('returns specific counts at key context fill levels', () => {
    expect(clutterCount(0.0)).toBe(0);
    expect(clutterCount(0.3)).toBe(0);
    expect(clutterCount(0.5)).toBeGreaterThan(0);
    expect(clutterCount(0.5)).toBeLessThan(MAX_CLUTTER);
    expect(clutterCount(0.7)).toBe(MAX_CLUTTER);
    expect(clutterCount(1.0)).toBe(MAX_CLUTTER);
  });

  it('gives the same count for the same fill on multiple calls', () => {
    const fills = [0, 0.25, 0.3, 0.5, 0.7, 1];
    for (const fill of fills) {
      expect(clutterCount(fill)).toBe(clutterCount(fill));
    }
  });

  it('keeps the first n pieces when going from n to n+1 pieces', () => {
    const fill1 = 0.35;
    const fill2 = 0.55;
    const count1 = clutterCount(fill1);
    const count2 = clutterCount(fill2);
    expect(count2).toBeGreaterThan(count1);

    const slots1 = Array.from({ length: count1 }, (_, i) => clutterSlot(i));
    const slots2 = Array.from({ length: count2 }, (_, i) => clutterSlot(i));

    for (let i = 0; i < count1; i++) {
      expect(slots2[i]).toEqual(slots1[i]);
    }
  });
});

describe('clutterSlot', () => {
  it('is deterministic per index', () => {
    expect(clutterSlot(5)).toEqual(clutterSlot(5));
    expect(clutterSlot(5)).not.toEqual(clutterSlot(6));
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
