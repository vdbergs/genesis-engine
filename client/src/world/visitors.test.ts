import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { VisitorMesh, VisitorsMesh, visitKindColor } from './visitors';
import { ROLE_COLORS } from './figures';

describe('VisitorMesh', () => {
  let disposeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    disposeSpy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
  });

  afterEach(() => {
    disposeSpy.mockRestore();
  });

  it('rescue-senior creates a walking figure with overalls and tool bag', () => {
    const visitor = new VisitorMesh('senior', ROLE_COLORS['rescue-senior']);
    expect(visitor.group.children.length).toBe(2); // pawn + full figure
    const full = visitor.group.children[1];
    expect(full).toBeDefined();

    let meshCount = 0;
    full?.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshCount++;
    });

    // Body, head, 4 limbs, sash, overalls and tool bag.
    expect(meshCount).toBeGreaterThan(5);
    visitor.dispose();
  });

  it('rescue-chief creates a go-kart with brass trim', () => {
    const visitor = new VisitorMesh('chief', ROLE_COLORS['rescue-chief']);
    expect(visitor.group.children.length).toBe(2); // pawn + go-kart
    const full = visitor.group.children[1];
    expect(full).toBeDefined();

    let meshCount = 0;
    full?.traverse((obj) => {
      if (obj.type === 'Mesh') meshCount++;
    });

    // Body, trim and 4 wheels.
    expect(meshCount).toBe(6);
    visitor.dispose();
  });

  it('cleaning-crew creates a figure with bucket', () => {
    const visitor = new VisitorMesh('crew', ROLE_COLORS['cleaning-crew']);
    expect(visitor.group.children.length).toBe(2); // pawn + full figure
    visitor.dispose();
  });

  it('shows pawn at far distance, full detail at near distance', () => {
    const visitor = new VisitorMesh('senior', ROLE_COLORS['rescue-senior']);
    const state = {
      key: 'senior:test',
      kind: 'senior' as const,
      zoneId: 'z',
      phase: 'arriving' as const,
      x: 0,
      z: 0,
      heading: 0,
    };

    // Far distance: show pawn
    visitor.setVisitState(state, 100);
    expect(visitor.group.children[0]?.visible).toBe(true); // pawn visible
    expect(visitor.group.children[1]?.visible).toBe(false); // full not visible

    // Near distance: show full
    visitor.setVisitState(state, 50);
    expect(visitor.group.children[0]?.visible).toBe(false); // pawn not visible
    expect(visitor.group.children[1]?.visible).toBe(true); // full visible

    visitor.dispose();
  });

  it('positions and orients mesh from visit state', () => {
    const visitor = new VisitorMesh('senior', ROLE_COLORS['rescue-senior']);
    const state = {
      key: 'senior:test',
      kind: 'senior' as const,
      zoneId: 'z',
      phase: 'arriving' as const,
      x: 5,
      z: 10,
      heading: Math.PI / 2,
    };

    visitor.setVisitState(state, 50);
    expect(visitor.group.position.x).toBe(5);
    expect(visitor.group.position.z).toBe(10);
    expect(visitor.group.rotation.y).toBeCloseTo(Math.PI / 2);

    visitor.dispose();
  });
});

describe('VisitorsMesh', () => {
  it('creates visitors for each visit state', () => {
    const visitors = new VisitorsMesh();
    const states = [
      {
        key: 'senior:s',
        kind: 'senior' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 0,
        z: 0,
        heading: 0,
      },
      {
        key: 'chief:c',
        kind: 'chief' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 1,
        z: 1,
        heading: 0,
      },
      {
        key: 'crew:k',
        kind: 'crew' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 2,
        z: 2,
        heading: 0,
      },
    ];

    visitors.update(states, 50);
    expect(visitors.group.children.length).toBe(3);

    visitors.dispose();
    expect(visitors.group.children.length).toBe(0);
  });

  it('removes visitors when no longer in state', () => {
    const visitors = new VisitorsMesh();
    const state = {
      key: 'senior:s',
      kind: 'senior' as const,
      zoneId: 'z',
      phase: 'arriving' as const,
      x: 0,
      z: 0,
      heading: 0,
    };

    visitors.update([state], 50);
    expect(visitors.group.children.length).toBe(1);

    visitors.update([], 50);
    expect(visitors.group.children.length).toBe(0);
  });

  it('switches detail level as camera distance changes', () => {
    const visitors = new VisitorsMesh();
    const states = [
      {
        key: 'senior:s',
        kind: 'senior' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 0,
        z: 0,
        heading: 0,
      },
    ];

    // Near: show full
    visitors.update(states, 50);
    let visitor = visitors.group.children[0];
    expect(visitor?.children[0]?.visible).toBe(false); // pawn hidden
    expect(visitor?.children[1]?.visible).toBe(true); // full shown

    // Far: show pawn
    visitors.update(states, 100);
    visitor = visitors.group.children[0];
    expect(visitor?.children[0]?.visible).toBe(true); // pawn shown
    expect(visitor?.children[1]?.visible).toBe(false); // full hidden
  });

  it('disposes all visitors and clears scene', () => {
    const visitors = new VisitorsMesh();
    const states = [
      {
        key: 'senior:s',
        kind: 'senior' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 0,
        z: 0,
        heading: 0,
      },
      {
        key: 'chief:c',
        kind: 'chief' as const,
        zoneId: 'z',
        phase: 'arriving' as const,
        x: 1,
        z: 1,
        heading: 0,
      },
    ];

    visitors.update(states, 50);
    expect(visitors.group.children.length).toBe(2);

    visitors.dispose();
    expect(visitors.group.children.length).toBe(0);
  });
});

describe('visitKindColor', () => {
  it('returns the correct color for each visitor kind', () => {
    expect(visitKindColor('senior')).toBe(ROLE_COLORS['rescue-senior']);
    expect(visitKindColor('chief')).toBe(ROLE_COLORS['rescue-chief']);
    expect(visitKindColor('crew')).toBe(ROLE_COLORS['cleaning-crew']);
  });

  it('rescue-senior is slate colored', () => {
    expect(visitKindColor('senior')).toBe(0x4e5d6c); // GE.slate
  });

  it('rescue-chief is terracotta colored', () => {
    expect(visitKindColor('chief')).toBe(0xc4643f); // GE.terracotta
  });
});
