import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import type { Agent, Factory } from '@world/types';
import { busySnapshot } from '@world/fixtures';
import { ReviewPressMesh } from './review-press';
import { pressSpot } from './visuals';

function agent(over: Partial<Agent>): Agent {
  return {
    id: 'a',
    role: 'reviewer',
    model: 'm',
    activity: 'reviewing',
    currentIssue: null,
    contextFill: 0,
    ...over,
  };
}

const withAgents = (agents: Agent[]): Factory => ({
  ...busySnapshot.factories[0]!,
  zones: [{ id: 'z', agents }],
});

describe('ReviewPressMesh', () => {
  it('shows reviewers and critics only', () => {
    const press = new ReviewPressMesh();
    press.update(
      withAgents([
        agent({ id: '1' }),
        agent({ id: '2', role: 'critic' }),
        agent({ id: '3', role: 'worker' }),
      ]),
    );
    expect(press.figureCount).toBe(2);
    expect(press.figure('3')).toBeUndefined();
  });

  it('detaches departed figures from the scene', () => {
    const press = new ReviewPressMesh();
    press.update(withAgents([agent({ id: '1' }), agent({ id: '2' })]));
    const gone = press.figure('2')!;
    press.update(withAgents([agent({ id: '1' })]));
    expect(press.figureCount).toBe(1);
    expect(gone.group.parent).toBeNull();
  });

  it('rebuilds a figure when its agent changes role', () => {
    const press = new ReviewPressMesh();
    press.update(withAgents([agent({ id: '1', role: 'reviewer' })]));
    const before = press.figure('1')!;
    press.update(withAgents([agent({ id: '1', role: 'critic' })]));
    const after = press.figure('1')!;
    expect(after).not.toBe(before);
    expect(after.role).toBe('critic');
    expect(before.group.parent).toBeNull();
  });

  it('keeps a crowd of reviewers on and around the press', () => {
    for (const activity of ['reviewing', 'idle'] as const) {
      for (let i = 0; i < 40; i++) {
        const spot = pressSpot(i, activity);
        expect(Math.abs(spot.x)).toBeLessThanOrEqual(2.5);
        expect(Math.abs(spot.z)).toBeLessThanOrEqual(2);
      }
    }
    // Reviewing figures stand in front of the 2-wide platform, not past its ends.
    for (let i = 0; i < 40; i++)
      expect(Math.abs(pressSpot(i, 'reviewing').x)).toBeLessThanOrEqual(1);
  });

  it('detaches its figures on dispose without disposing shared geometry or materials', () => {
    const press = new ReviewPressMesh();
    press.update(withAgents([agent({ id: '1' }), agent({ id: '2', role: 'critic' })]));
    const figures = [press.figure('1')!, press.figure('2')!];
    const spies: ReturnType<typeof vi.fn>[] = [];
    const originals: [{ dispose(): void }, () => void][] = [];
    press.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      for (const r of [obj.geometry, obj.material as THREE.Material]) {
        const spy = vi.fn();
        originals.push([r, r.dispose]);
        r.dispose = spy;
        spies.push(spy);
      }
    });
    press.dispose();
    for (const [r, dispose] of originals) r.dispose = dispose;
    expect(press.figureCount).toBe(0);
    for (const f of figures) expect(f.group.parent).toBeNull();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
