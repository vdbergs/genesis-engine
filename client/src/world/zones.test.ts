import { describe, it, expect } from 'vitest';
import type { Agent, DockQueueItem, Zone } from '@world/types';
import * as THREE from 'three';
import { DockMesh } from './docks';
import { ZoneMesh } from './zones';
import { MAX_CRATES } from './visuals';

function canvas(): HTMLCanvasElement {
  return { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
}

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

describe('ZoneMesh', () => {
  it('is dimmed with no issue and lit with one, from its own agents', () => {
    const z = new ZoneMesh(canvas);
    const busy: Zone = { id: 'a', agents: [agent({ currentIssue: 9, activity: 'working' })] };
    z.update(busy);
    expect(z.isActive).toBe(true);
    expect(z.issue).toBe(9);
    z.update({ id: 'a', agents: [agent({})] });
    expect(z.isActive).toBe(false);
    expect(z.issue).toBeNull();
  });

  it('shows clutter by context fill without rearranging pieces', () => {
    const z = new ZoneMesh(canvas);
    const at = (fill: number) =>
      z.update({ id: 'a', agents: [agent({ currentIssue: 1, activity: 'working', contextFill: fill })] });
    at(0.2);
    expect(z.clutterShown).toBe(0);
    at(0.5);
    const mid = z.clutterShown;
    expect(mid).toBeGreaterThan(0);
    at(0.7);
    expect(z.clutterShown).toBeGreaterThan(mid);
    at(0);
    expect(z.clutterShown).toBe(0);
  });

  it('draws clutter as one InstancedMesh sharing geometry and material across zones', () => {
    const clutterOf = (z: ZoneMesh) =>
      z.group.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)!;
    const a = clutterOf(new ZoneMesh(canvas));
    const b = clutterOf(new ZoneMesh(canvas));
    expect(a).toBeDefined();
    expect(a.geometry).toBe(b.geometry);
    expect(a.material).toBe(b.material);
  });

  it('adds and removes figures with the zone agents', () => {
    const z = new ZoneMesh(canvas);
    z.update({ id: 'a', agents: [agent({ id: '1' }), agent({ id: '2' })] });
    expect(z.figureCount).toBe(2);
    z.update({ id: 'a', agents: [agent({ id: '2' })] });
    expect(z.figureCount).toBe(1);
  });

  it('leaves reviewers and critics to the review press', () => {
    const z = new ZoneMesh(canvas);
    z.update({
      id: 'a',
      agents: [
        agent({ id: '1' }),
        agent({ id: '2', role: 'reviewer', activity: 'reviewing' }),
        agent({ id: '3', role: 'critic' }),
      ],
    });
    expect(z.figureCount).toBe(1);
    expect(z.figure('1')).toBeDefined();
    expect(z.figure('2')).toBeUndefined();
    expect(z.figure('3')).toBeUndefined();
  });

  it('still lights its whiteboard and clutter from a reviewer working its issue', () => {
    const z = new ZoneMesh(canvas);
    z.update({
      id: 'a',
      agents: [agent({ role: 'reviewer', activity: 'reviewing', currentIssue: 7, contextFill: 0.9 })],
    });
    expect(z.figureCount).toBe(0);
    expect(z.isActive).toBe(true);
    expect(z.issue).toBe(7);
    expect(z.clutterShown).toBeGreaterThan(0);
  });
});

describe('ZoneMesh figures', () => {
  it('stand at y=0 relative to the zone floor, clear of the table', () => {
    const z = new ZoneMesh(canvas);
    z.update({
      id: 'a',
      agents: [
        agent({ id: '1', activity: 'working' }),
        agent({ id: '2', activity: 'working' }),
        agent({ id: '3', activity: 'idle' }),
      ],
    });
    z.tick(0);
    z.tick(500);
    for (const id of ['1', '2', '3']) {
      const f = z.figure(id);
      expect(f?.group.position.y).toBe(0);
      expect(f?.group.position.z).toBeGreaterThan(0);
    }
  });
});

describe('DockMesh', () => {
  const item = (number: number): DockQueueItem => ({ number, title: 't', waitingMs: 0 });

  it('shows one crate per waiting PR and follows the queue', () => {
    const d = new DockMesh();
    d.update([item(1), item(2), item(3)]);
    expect(d.crateCount).toBe(3);
    expect(d.cratePrs).toEqual([1, 2, 3]);
    d.update([item(2)]);
    expect(d.crateCount).toBe(1);
    d.update([]);
    expect(d.crateCount).toBe(0);
  });

  it('caps a very long queue', () => {
    const d = new DockMesh();
    d.update(Array.from({ length: 200 }, (_, i) => item(i)));
    expect(d.crateCount).toBe(MAX_CRATES);
  });
});
