import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { getSlot } from '../assets';
import { AgentFigure } from '../figures';
import {
  buildGreyboxFigure,
  legSwing,
  PERSON_HEIGHT,
  wheelAngle,
  type FigureRole,
} from './figures';

const ROLES: FigureRole[] = [
  'worker',
  'reviewer',
  'critic',
  'manager',
  'ceo',
  'rescue-senior',
  'rescue-chief',
  'cleaning-crew',
];

const height = (o: THREE.Object3D): number => {
  o.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(o);
  return box.max.y - box.min.y;
};

const wheelsOf = (o: THREE.Object3D): THREE.Object3D[] => {
  const found: THREE.Object3D[] = [];
  o.traverse((c) => {
    if (c.name.startsWith('vehicle.wheel-')) found.push(c);
  });
  return found;
};

describe('greybox figures', () => {
  it.each(ROLES)('%s builds a body, a head and its marker', (role) => {
    const { object } = buildGreyboxFigure(role);
    expect(object.getObjectByName('figure.body')).toBeInstanceOf(THREE.Mesh);
    expect(object.getObjectByName('figure.head')).toBeInstanceOf(THREE.Mesh);
    expect(object.getObjectByName(`figure.marker.${role}`)).toBeInstanceOf(THREE.Mesh);
  });

  it('a person is 1.8 m tall; the CEO is taller', () => {
    for (const role of ROLES.filter((r) => r !== 'ceo')) {
      expect(height(buildGreyboxFigure(role).object)).toBeCloseTo(PERSON_HEIGHT, 2);
    }
    expect(height(buildGreyboxFigure('ceo').object)).toBeGreaterThan(PERSON_HEIGHT);
  });

  it('go-kart and truck have four wheels', () => {
    for (const slot of ['vehicle.go-kart', 'vehicle.truck'] as const) {
      expect(wheelsOf(getSlot(slot, 'greybox')({}).object)).toHaveLength(4);
    }
  });

  it('leg swing and wheel rotation depend on elapsed time only', () => {
    expect(legSwing(1234)).toBe(legSwing(1234));
    expect(wheelAngle(2000)).toBeCloseTo(2 * wheelAngle(1000));

    const figure = getSlot('figure', 'greybox')({ role: 'worker' });
    const leg = figure.object.getObjectByName('figure.leg-l')!;
    figure.update?.({ moving: true }, 300);
    const first = leg.rotation.x;
    figure.update?.({ moving: true }, 700);
    figure.update?.({ moving: true }, 300);
    expect(leg.rotation.x).toBe(first);
    figure.update?.({ moving: false }, 900);
    expect(leg.rotation.x).toBe(0);

    const kart = getSlot('vehicle.go-kart', 'greybox')({});
    kart.update?.({ moving: true }, 500);
    const wheel = wheelsOf(kart.object)[0];
    const angle = wheel.rotation.x;
    kart.update?.({ moving: true }, 900);
    kart.update?.({ moving: true }, 500);
    expect(wheel.rotation.x).toBe(angle);
  });

  it('adding and removing 50 figures allocates no geometry or material', () => {
    // three.js numbers geometries and materials from per-kind counters.
    const next = (): [number, number] => [
      new THREE.BufferGeometry().id,
      (new THREE.MeshBasicMaterial() as unknown as { id: number }).id,
    ];
    // Build every role once so the shared geometry exists before counting.
    for (const role of ROLES) getSlot('figure', 'greybox')({ role }).dispose();
    const before = next();
    const scene = new THREE.Group();
    const built = Array.from({ length: 50 }, (_, i) =>
      getSlot('figure', 'greybox')({ role: ROLES[i % ROLES.length] }),
    );
    for (const f of built) scene.add(f.object);
    expect(scene.children).toHaveLength(50);
    for (const f of built) f.dispose();
    const after = next();
    // Only the probe allocated by `next` itself.
    expect(after[0] - before[0]).toBe(1);
    expect(after[1] - before[1]).toBe(1);
    expect(scene.children).toHaveLength(0);
  });

  it('an AgentFigure in greybox style uses the greybox parts and still walks', () => {
    const figure = new AgentFigure('worker', undefined, 'greybox');
    expect(figure.group.getObjectByName('figure.marker.worker')).toBeDefined();
    figure.setSpot({ x: 0, z: 0 });
    figure.setSpot({ x: 5, z: 0 });
    figure.update(0, 'walking');
    figure.update(100, 'walking');
    expect(figure.walking).toBe(true);
    expect(figure.leftLeg.rotation.x).toBeCloseTo(legSwing(100));
  });
});
