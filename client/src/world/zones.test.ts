import { afterEach, describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import type { Agent, DockQueueItem, Zone } from '@world/types';
import { DockMesh } from './docks';
import { ZoneMesh } from './zones';
import { MAX_CRATES } from './visuals';

function canvas(): HTMLCanvasElement {
  return { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
}

// Whiteboards are cached across zones, so every zone made here is disposed after its test.
const made: ZoneMesh[] = [];
afterEach(() => {
  for (const z of made.splice(0)) z.dispose();
});

function makeZone(): ZoneMesh {
  const z = new ZoneMesh(canvas);
  made.push(z);
  return z;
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
    const z = makeZone();
    const busy: Zone = { id: 'a', agents: [agent({ currentIssue: 9, activity: 'working' })] };
    z.update(busy);
    expect(z.isActive).toBe(true);
    expect(z.issue).toBe(9);
    z.update({ id: 'a', agents: [agent({})] });
    expect(z.isActive).toBe(false);
    expect(z.issue).toBeNull();
  });

  it('dims the pad and whiteboard by colour when there is no issue', () => {
    const z = makeZone();
    z.update({ id: 'a', agents: [agent({ currentIssue: 9, activity: 'working' })] });
    const litPad = z.padMaterial as THREE.MeshLambertMaterial;
    const litBoard = z.whiteboardMaterial;
    z.update({ id: 'a', agents: [agent({})] });
    expect((z.padMaterial as THREE.MeshLambertMaterial).color.getHex()).not.toBe(litPad.color.getHex());
    expect(z.whiteboardMaterial.color.getHex()).not.toBe(litBoard.color.getHex());
    z.dispose();
  });

  it('keeps each zone on its own issue', () => {
    const a = makeZone();
    const b = makeZone();
    a.update({ id: 'a', agents: [agent({ currentIssue: 1, activity: 'working' })] });
    b.update({ id: 'b', agents: [agent({})] });
    expect([a.issue, b.issue]).toEqual([1, null]);
    expect([a.isActive, b.isActive]).toEqual([true, false]);
    expect(a.whiteboardMaterial).not.toBe(b.whiteboardMaterial);
    a.dispose();
    b.dispose();
  });

  it('shares one whiteboard texture between zones on the same issue and frees it with the last', () => {
    const a = makeZone();
    const b = makeZone();
    const work = { id: 'a', agents: [agent({ currentIssue: 5, activity: 'working' as const })] };
    a.update(work);
    b.update(work);
    expect(a.whiteboardMaterial).toBe(b.whiteboardMaterial);
    const dispose = vi.spyOn(a.whiteboardMaterial, 'dispose');
    a.dispose();
    a.dispose();
    expect(dispose).not.toHaveBeenCalled();
    b.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('detaches figures and ignores updates after dispose', () => {
    const z = makeZone();
    z.update({ id: 'a', agents: [agent({ id: '1', currentIssue: 3 })] });
    const figure = z.figure('1')!;
    z.dispose();
    expect(z.figureCount).toBe(0);
    expect(figure.group.parent).toBeNull();
    z.update({
      id: 'a',
      agents: [agent({ id: '1', currentIssue: 4, contextFill: 1 }), agent({ id: '2' })],
    });
    expect(z.figureCount).toBe(0);
    expect(figure.group.parent).toBeNull();
    expect(z.clutterShown).toBe(0);
    expect(z.issue).toBe(3);
    z.dispose();
  });

  it('shows clutter by context fill without rearranging pieces', () => {
    const z = makeZone();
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
    const a = clutterOf(makeZone());
    const b = clutterOf(makeZone());
    expect(a).toBeDefined();
    expect(a.geometry).toBe(b.geometry);
    expect(a.material).toBe(b.material);
  });

  it('adds and removes figures with the zone agents', () => {
    const z = makeZone();
    z.update({ id: 'a', agents: [agent({ id: '1' }), agent({ id: '2' })] });
    expect(z.figureCount).toBe(2);
    z.update({ id: 'a', agents: [agent({ id: '2' })] });
    expect(z.figureCount).toBe(1);
  });

  it('leaves reviewers and critics to the review press', () => {
    const z = makeZone();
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
    const z = makeZone();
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
    const z = makeZone();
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

describe('ZoneMesh tidying', () => {
  const working = (over: Partial<Agent> = {}): Zone => ({
    id: 'a',
    agents: [agent({ id: '1', currentIssue: 5, activity: 'working', contextFill: 0.8, ...over })],
  });
  // Run frames until `done`, giving up after 20 simulated seconds; returns the last frame time.
  function run(z: ZoneMesh, done: () => boolean, from = 0): number {
    let t = from;
    for (let i = 0; i < 400 && !done(); i++) z.tick((t += 50));
    return t;
  }

  it('compacting activity: crew arrives, clutter clears, crew leaves and clutter stays clear', () => {
    const z = makeZone();
    z.update(working());
    z.tick(0);
    expect(z.clutterShown).toBeGreaterThan(0);

    z.update(working({ activity: 'compacting' }));
    expect(z.isTidying).toBe(true);
    expect(z.crewCount).toBe(3);
    expect(z.cartInZone).toBe(true);
    expect(z.crewArrived).toBe(false);
    expect(z.clutterShown).toBe(0);
    expect(z.statusPill).toEqual({ label: 'Tidying up', icon: '\u{1F9F9}', color: '--ge-tidy' });
    const t = run(z, () => z.crewArrived);
    expect(z.crewArrived).toBe(true);
    expect(z.clutterShown).toBe(0);

    z.update(working());
    expect(z.isTidying).toBe(false);
    expect(z.statusPill).toBeNull();
    expect(z.crewCount).toBe(3); // still walking off
    run(z, () => z.crewCount === 0 && !z.cartInZone, t);
    expect(z.crewCount).toBe(0);
    expect(z.cartInZone).toBe(false);
    // The sweep lasts: the context is no fuller than when it was swept.
    expect(z.clutterShown).toBe(0);
    z.update(working({ contextFill: 1 }));
    expect(z.clutterShown).toBeGreaterThan(0);
  });

  it('a compact event sends the crew, sweeps, then they leave', () => {
    const z = makeZone();
    z.update(working());
    z.tick(0);
    z.compact('context_70_percent');
    expect(z.isTidying).toBe(true);
    expect(z.crewCount).toBe(3);
    expect(z.clutterShown).toBe(0);
    const t = run(z, () => !z.isTidying);
    expect(z.isTidying).toBe(false);
    expect(z.statusPill).toBeNull();
    run(z, () => z.crewCount === 0, t);
    expect(z.crewCount).toBe(0);
    expect(z.clutterShown).toBe(0);
  });

  it('a forced compact hands the worker a clipboard', () => {
    const z = makeZone();
    z.update(working());
    z.tick(0);
    z.compact('forced: local model context full');
    expect(z.figure('1')!.holdingClipboard).toBe(false);
    expect(z.clipboardHandedOff).toBe(false);
    const t = run(z, () => z.clipboardHandedOff);
    expect(z.clipboardHandedOff).toBe(true);
    z.tick(t + 50);
    expect(z.figure('1')!.holdingClipboard).toBe(true);
    const end = run(z, () => !z.isTidying, t + 50);
    z.tick(end + 50);
    expect(z.figure('1')!.holdingClipboard).toBe(false);
  });

  it('a clear event sweeps, wipes the whiteboard and dims the zone', () => {
    const z = makeZone();
    z.update(working());
    z.tick(0);
    const litBoard = z.whiteboardMaterial;
    const litPad = z.padMaterial;
    expect(z.isActive).toBe(true);

    z.clear();
    expect(z.isTidying).toBe(true);
    expect(z.crewCount).toBe(3);
    expect(z.clutterShown).toBe(0);
    expect(z.issue).toBeNull();
    expect(z.isActive).toBe(false);
    expect(z.whiteboardMaterial).not.toBe(litBoard);
    expect(z.padMaterial).not.toBe(litPad);

    // A snapshot still showing the finished issue does not light the zone again.
    z.update(working());
    expect(z.isActive).toBe(false);
    expect(z.issue).toBeNull();
    expect(z.clutterShown).toBe(0);
  });

  it('disposing removes the crew, cart and pill from the group', () => {
    const z = makeZone();
    z.update(working({ activity: 'compacting' }));
    const before = z.group.children.length;
    z.dispose();
    expect(z.crewCount).toBe(0);
    expect(z.cartInZone).toBe(false);
    expect(z.group.children.length).toBeLessThan(before);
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

  it('disposes only its instanced mesh, not the shared geometry and material', () => {
    const d = new DockMesh();
    const crates = d.group.children[0] as THREE.InstancedMesh;
    const geo = vi.spyOn(crates.geometry, 'dispose');
    const mat = vi.spyOn(crates.material as THREE.Material, 'dispose');
    const own = vi.spyOn(crates, 'dispose');
    d.dispose();
    expect(own).toHaveBeenCalledOnce();
    expect(geo).not.toHaveBeenCalled();
    expect(mat).not.toHaveBeenCalled();
  });

  it('caps a very long queue', () => {
    const d = new DockMesh();
    d.update(Array.from({ length: 200 }, (_, i) => item(i)));
    expect(d.crateCount).toBe(MAX_CRATES);
  });
});
