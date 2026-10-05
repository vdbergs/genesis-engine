import { describe, it, expect } from 'vitest';
import { AgentFigure } from './figures';

describe('AgentFigure', () => {
  it('stands on the ground and holds still when idle', () => {
    const f = new AgentFigure('worker');
    f.setSpot({ x: 1, z: 2 });
    f.update(100, 'idle');
    const a = f.leftArm.rotation.x;
    f.update(700, 'idle');
    expect(f.leftArm.rotation.x).toBe(a);
    expect(f.group.position.y).toBe(0);
    expect(f.group.position.x).toBe(1);
  });

  it('swings arms about x when working', () => {
    const f = new AgentFigure('worker');
    f.setSpot({ x: 0, z: 0 });
    f.update(100, 'working');
    const a = f.leftArm.rotation.x;
    f.update(350, 'working');
    expect(f.leftArm.rotation.x).not.toBe(a);
    expect(f.leftArm.rotation.z).toBe(0);
  });

  it('tilts the head when reviewing', () => {
    const f = new AgentFigure('reviewer');
    f.setSpot({ x: 0, z: 0 });
    f.update(0, 'reviewing');
    expect(f.head.rotation.z).not.toBe(0);
  });

  it('walks to a new spot, then stops', () => {
    const f = new AgentFigure('worker');
    f.setSpot({ x: 0, z: 0 });
    f.update(0, 'idle');
    f.setSpot({ x: 1, z: 0 });
    f.update(100, 'idle');
    expect(f.walking).toBe(true);
    expect(f.group.position.x).toBeGreaterThan(0);
    for (let t = 200; t < 2000; t += 100) f.update(t, 'idle');
    expect(f.walking).toBe(false);
    expect(f.group.position.x).toBeCloseTo(1);
  });
});
