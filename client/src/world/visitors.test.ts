import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { VisitorMesh, VisitorsMesh, visitKindColor } from './visitors';
import { AgentFigure, GoKart, ROLE_COLORS } from './figures';
import type { VisitKind, VisitState } from './visits';

function state(kind: VisitKind, over: Partial<VisitState> = {}): VisitState {
  return {
    key: `${kind}:x`,
    kind,
    zoneId: 'z',
    phase: 'arriving',
    x: 0,
    z: 0,
    heading: 0,
    ...over,
  };
}

function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) out.push(o);
  });
  return out;
}

const NEAR = 20;
const FAR = 100;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('VisitorMesh', () => {
  it('a senior engineer is a walking figure in overalls with a tool bag', () => {
    const v = new VisitorMesh('senior');
    const figure = v.figure;
    expect(figure).toBeInstanceOf(AgentFigure);
    expect(figure?.role).toBe('rescue-senior');
    // Pawn plus body, head, 4 limbs, sash, overalls and tool bag.
    expect(meshes(figure!.group).length).toBe(10);

    const angles = [0, 150, 300, 450].map((t) => {
      v.setVisitState(state('senior'), NEAR, t);
      return figure!.leftArm.rotation.x;
    });
    expect(new Set(angles).size).toBeGreaterThan(1);
    v.dispose();
  });

  it('the senior overalls differ in colour from the shirt', () => {
    const v = new VisitorMesh('senior');
    const colors = new Set(
      meshes(v.figure!.group).map((m) => (m.material as THREE.MeshLambertMaterial).color.getHex()),
    );
    const body = (v.figure!.body.material as THREE.MeshLambertMaterial).color.getHex();
    expect(body).not.toBe(ROLE_COLORS['rescue-senior']);
    expect(colors.has(ROLE_COLORS['rescue-senior'])).toBe(true);
    v.dispose();
  });

  it('a chief engineer is a terracotta go-kart, not a figure', () => {
    const v = new VisitorMesh('chief');
    expect(v.figure).toBeNull();
    const kart = v.group.children[1] as THREE.Group;
    expect(meshes(kart).length).toBe(new GoKart().group.children.length);
    const body = meshes(kart)[0].material as THREE.MeshLambertMaterial;
    expect(body.color.getHex()).toBe(0xc4643f);
    v.dispose();
  });

  it('shows a pawn at Far zoom and the full figure at Near', () => {
    const v = new VisitorMesh('senior');
    const [pawn, full] = v.group.children;

    v.setVisitState(state('senior'), FAR);
    expect(pawn.visible).toBe(true);
    expect(full.visible).toBe(false);

    v.setVisitState(state('senior'), NEAR);
    expect(pawn.visible).toBe(false);
    expect(full.visible).toBe(true);
    v.dispose();
  });

  it('positions and orients the mesh from the visit state', () => {
    const v = new VisitorMesh('senior');
    v.setVisitState(state('senior', { x: 5, z: 10, heading: Math.PI / 2 }), NEAR);
    expect(v.group.position.x).toBe(5);
    expect(v.group.position.z).toBe(10);
    expect(v.group.rotation.y).toBeCloseTo(Math.PI / 2);
    v.dispose();
  });

  it('dispose detaches every mesh and disposes the pawn geometry and material', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
    const parent = new THREE.Group();
    const v = new VisitorMesh('senior');
    parent.add(v.group);
    v.dispose();

    expect(parent.children.length).toBe(0);
    expect(v.group.children.length).toBe(0);
    expect(meshes(v.group).length).toBe(0);
    expect(geoDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
  });

  it('keeps shared pawn resources alive until the last visitor is disposed', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const a = new VisitorMesh('senior');
    const b = new VisitorMesh('crew');
    a.dispose();
    expect(geoDispose).not.toHaveBeenCalled();
    b.dispose();
    expect(geoDispose).toHaveBeenCalledTimes(1);

    // A later visitor gets fresh resources and can be shown.
    const c = new VisitorMesh('chief');
    c.setVisitState(state('chief'), FAR);
    expect(c.group.children[0].visible).toBe(true);
    c.dispose();
  });

  it('dispose is idempotent', () => {
    const a = new VisitorMesh('senior');
    const b = new VisitorMesh('chief');
    a.dispose();
    a.dispose();
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    b.dispose();
    expect(geoDispose).toHaveBeenCalledTimes(1);
  });
});

describe('VisitorsMesh', () => {
  it('creates one visitor per visit state', () => {
    const visitors = new VisitorsMesh();
    visitors.update(
      [
        state('senior', { key: 's' }),
        state('chief', { key: 'c' }),
        state('crew', { key: 'k' }),
      ],
      NEAR,
    );
    expect(visitors.group.children.length).toBe(3);
    visitors.dispose();
  });

  it('leaves no meshes, geometries or materials once the visits end', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
    const visitors = new VisitorsMesh();
    const states = [state('senior', { key: 's' }), state('chief', { key: 'c' })];

    visitors.update(states, NEAR);
    const removed = visitors.group.children.slice();
    expect(meshes(visitors.group).length).toBeGreaterThan(0);

    visitors.update([], NEAR);
    expect(visitors.group.children.length).toBe(0);
    for (const g of removed) expect(meshes(g).length).toBe(0);
    expect(geoDispose).toHaveBeenCalledTimes(1);
    // One pawn material per colour: slate and terracotta.
    expect(matDispose).toHaveBeenCalledTimes(2);
  });

  it('removes only the visitors whose visit ended', () => {
    const visitors = new VisitorsMesh();
    visitors.update([state('senior', { key: 's' }), state('crew', { key: 'k' })], NEAR);
    visitors.update([state('crew', { key: 'k' })], NEAR);
    expect(visitors.group.children.length).toBe(1);
    visitors.dispose();
  });

  it('switches detail level as the camera distance changes', () => {
    const visitors = new VisitorsMesh();
    const states = [state('senior', { key: 's' })];

    visitors.update(states, NEAR);
    const visitor = visitors.group.children[0];
    expect(visitor.children[0].visible).toBe(false);
    expect(visitor.children[1].visible).toBe(true);

    visitors.update(states, FAR);
    expect(visitor.children[0].visible).toBe(true);
    expect(visitor.children[1].visible).toBe(false);
    visitors.dispose();
  });

  it('dispose clears every visitor', () => {
    const geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const visitors = new VisitorsMesh();
    visitors.update([state('senior', { key: 's' }), state('chief', { key: 'c' })], NEAR);
    visitors.dispose();
    expect(visitors.group.children.length).toBe(0);
    expect(geoDispose).toHaveBeenCalledTimes(1);
  });
});

describe('visitKindColor', () => {
  it('returns the role colour for each visitor kind', () => {
    expect(visitKindColor('senior')).toBe(ROLE_COLORS['rescue-senior']);
    expect(visitKindColor('chief')).toBe(ROLE_COLORS['rescue-chief']);
    expect(visitKindColor('crew')).toBe(ROLE_COLORS['cleaning-crew']);
  });

  it('senior is slate and chief is terracotta', () => {
    expect(visitKindColor('senior')).toBe(0x4e5d6c);
    expect(visitKindColor('chief')).toBe(0xc4643f);
  });
});
