import { describe, it, expect } from 'vitest';
import { MarkersMesh } from './markers';
import type { Marker } from '../markers';

const anchors = new Map([
  ['hq', { x: 0, z: 0 }],
  ['o/a', { x: 30, z: 10 }],
]);

describe('greybox markers', () => {
  it('draws one labelled object per marker and removes it when the marker clears', () => {
    const mesh = new MarkersMesh();
    const markers: Marker[] = [
      { kind: 'needs-you', anchor: 'hq', count: 2 },
      { kind: 'limit', anchor: 'o/a' },
    ];
    mesh.update(markers, anchors);
    expect(mesh.group.children).toHaveLength(2);
    expect(mesh.group.getObjectByName('label.Needs you (2)')).toBeDefined();
    expect(mesh.group.getObjectByName('label.Limit')).toBeDefined();
    mesh.update([markers[1]!], anchors);
    expect(mesh.names).toEqual(['limit@o/a']);
    expect(mesh.group.children).toHaveLength(1);
    mesh.dispose();
    expect(mesh.group.children).toHaveLength(0);
  });

  it('spreads several markers at one anchor to distinct positions', () => {
    const mesh = new MarkersMesh();
    mesh.update(
      [
        { kind: 'review', anchor: 'hq' },
        { kind: 'needs-you', anchor: 'hq', count: 1 },
      ],
      anchors,
    );
    const [a, b] = mesh.group.children;
    expect(a!.position.distanceTo(b!.position)).toBeGreaterThan(1);
    mesh.dispose();
  });

  it('puts the reason code in the needs-you label', () => {
    const mesh = new MarkersMesh();
    mesh.update([{ kind: 'needs-you', anchor: 'hq', count: 2, reason: 'drift' }], anchors);
    expect(mesh.group.getObjectByName('label.Needs you (2) · drift')).toBeDefined();
    mesh.dispose();
  });

  it('skips a marker whose anchor is not in the town', () => {
    const mesh = new MarkersMesh();
    mesh.update([{ kind: 'rescue', anchor: 'o/gone' }], anchors);
    expect(mesh.group.children).toHaveLength(0);
  });
});
