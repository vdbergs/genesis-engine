import { describe, it, expect } from 'vitest';
import type { AgentActivity, VisibleRole } from '@world/types';
import { AgentFigure } from './figures';

const ACTIVITIES: AgentActivity[] = ['idle', 'working', 'reviewing', 'walking', 'compacting'];
const ROLES: VisibleRole[] = [
  'worker',
  'reviewer',
  'critic',
  'rescue-senior',
  'rescue-chief',
  'cleaning-crew',
];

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

  it('poses every activity for every role, on the ground, swinging about x only', () => {
    for (const role of ROLES) {
      const idle = new AgentFigure(role);
      idle.setSpot({ x: 0, z: 0 });
      idle.update(0, 'idle');
      idle.update(300, 'idle');
      for (const activity of ACTIVITIES) {
        const f = new AgentFigure(role);
        f.setSpot({ x: 0, z: 0 });
        f.update(0, activity);
        f.update(300, activity);
        expect(f.group.position.y).toBe(0);
        for (const limb of [f.leftArm, f.rightArm, f.leftLeg, f.rightLeg]) {
          expect(limb.rotation.y).toBe(0);
          expect(limb.rotation.z).toBe(0);
        }
        if (activity === 'idle') continue;
        const moved = [
          f.leftArm.rotation.x - idle.leftArm.rotation.x,
          f.rightArm.rotation.x - idle.rightArm.rotation.x,
          f.leftLeg.rotation.x - idle.leftLeg.rotation.x,
          f.head.rotation.z - idle.head.rotation.z,
          f.head.rotation.x - idle.head.rotation.x,
        ];
        expect(moved.some((d) => d !== 0)).toBe(true);
      }
    }
  });

  it('shows a clipboard for reviewers and for anyone reviewing', () => {
    const reviewer = new AgentFigure('reviewer');
    reviewer.update(0, 'idle');
    expect(reviewer.holdingClipboard).toBe(true);
    const worker = new AgentFigure('worker');
    worker.update(0, 'working');
    expect(worker.holdingClipboard).toBe(false);
    worker.update(100, 'reviewing');
    expect(worker.holdingClipboard).toBe(true);
  });

  it('gives worker, reviewer and critic different looks beyond colour', () => {
    const shape = (role: VisibleRole) => {
      const f = new AgentFigure(role, 0x808080);
      f.update(0, 'idle');
      const kinds: string[] = [];
      f.group.traverse((o) => {
        const m = o as { geometry?: { parameters?: unknown }; visible: boolean };
        if (m.geometry && m.visible) kinds.push(JSON.stringify(m.geometry.parameters));
      });
      return kinds.sort().join('|');
    };
    expect(new Set([shape('worker'), shape('reviewer'), shape('critic')]).size).toBe(3);
  });
});
