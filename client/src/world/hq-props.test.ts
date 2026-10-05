import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { busySnapshot, limitReachedSnapshot } from '@world/fixtures';
import { BALER_CYCLE_S } from './hq-props';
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
