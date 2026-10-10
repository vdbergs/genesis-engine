import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { busySnapshot, limitReachedSnapshot } from '@world/fixtures';
import { BALER_CYCLE_S, type Baler, type CeoFigure } from './hq-props';
import { HQMesh } from './meshes';

const HQ_TRIANGLE_BUDGET = 15_000;

function triangles(root: THREE.Object3D): number {
  let total = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const g = obj.geometry as THREE.BufferGeometry;
    total += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  });
  return total;
}

describe('HQ props', () => {
  it('stays within the HQ triangle budget', () => {
    const hq = new HQMesh();
    expect(triangles(hq.group)).toBeLessThan(HQ_TRIANGLE_BUDGET);
    hq.dispose();
  });

  it('stands on the ground, with no plinth under it', () => {
    const hq = new HQMesh();
    const box = new THREE.Box3().setFromObject(hq.group);
    expect(box.min.y).toBeCloseTo(0);
    hq.dispose();
  });

  it('disposes the CEO and baler geometry and materials with HQ', () => {
    const hq = new HQMesh();
    const props = hq as unknown as { ceo: CeoFigure; baler: Baler };
    const spies: ReturnType<typeof vi.fn>[] = [];
    for (const prop of [props.ceo, props.baler]) {
      expect(prop.group.parent).toBe(hq.group);
      prop.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        for (const r of [obj.geometry, obj.material as THREE.Material]) {
          const spy = vi.fn();
          r.dispose = spy;
          spies.push(spy);
        }
      });
    }
    expect(spies.length).toBeGreaterThan(20);
    hq.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalled();
  });

  it('changes state without adding or removing meshes', () => {
    const hq = new HQMesh();
    const count = (): number => {
      let n = 0;
      hq.group.traverse(() => n++);
      return n;
    };
    const before = count();
    for (const snapshot of [busySnapshot, limitReachedSnapshot, busySnapshot]) {
      hq.setUsage(snapshot.hq.usage);
      hq.setFactories(snapshot.factories);
      hq.setProxyHealthy(snapshot.hq.proxyHealthy);
      hq.ringPhone();
      for (let t = 0; t < BALER_CYCLE_S * 6; t += 0.1) hq.tick(0.1);
      hq.setProxyHealthy(false);
    }
    expect(count()).toBe(before);
    hq.dispose();
  });

  it('drives the CEO from usage, factories and alerts', () => {
    const hq = new HQMesh();
    hq.setUsage(busySnapshot.hq.usage);
    hq.setFactories(busySnapshot.factories.map((f) => ({ ...f, nameplate: 'normal' as const })));
    expect(hq.ceoState).toBe('idle');
    hq.ringPhone();
    expect(hq.ceoState).toBe('ringing');
    hq.tick(7);
    expect(hq.ceoState).toBe('idle');
    hq.setFactories(busySnapshot.factories.map((f) => ({ ...f, nameplate: 'needs-you' as const })));
    expect(hq.ceoState).toBe('texting');
    hq.setUsage(limitReachedSnapshot.hq.usage);
    expect(hq.ceoState).toBe('phone-out');
    hq.dispose();
  });

  it('runs the baler while the proxy is healthy and stops it when down', () => {
    const hq = new HQMesh();
    hq.setUsage(busySnapshot.hq.usage);
    expect(hq.balerRunning).toBe(true);
    hq.setProxyHealthy(false);
    expect(hq.balerRunning).toBe(false);
    hq.setProxyHealthy(true);
    expect(hq.balerRunning).toBe(true);
    hq.dispose();
  });

  it('stacks bales slowly while running and not when stopped', () => {
    const hq = new HQMesh();
    hq.setUsage(busySnapshot.hq.usage);
    const bales = (): number => (hq as unknown as { baler: { baleCount: number } }).baler.baleCount;
    for (let t = 0; t < BALER_CYCLE_S * 2; t += 1 / 60) hq.tick(1 / 60);
    const running = bales();
    expect(running).toBeGreaterThanOrEqual(1);
    hq.setProxyHealthy(false);
    for (let t = 0; t < BALER_CYCLE_S * 3; t += 1 / 60) hq.tick(1 / 60);
    expect(bales()).toBe(running);
    hq.dispose();
  });
});
