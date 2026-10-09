import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { buildTownLayout } from '@world/town-layout';
import { BOUNDS_MARGIN, fitBounds, fitHq, townBounds } from './camera-fit';

/** The default camera in main.ts: 45° field of view, looking down from (1, 0.8, 1). */
const FOV = 45;
const DIRECTION = new THREE.Vector3(1, 0.8, 1).normalize();
const WIDTH = 1280;
const HEIGHT = 720;

describe('the default camera', () => {
  it('fits the whole town with every building at least 40 px wide at 1280x720', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3', 'a/f4', 'a/f5', 'a/f6']);
    const bounds = townBounds(layout);
    const { target, distance } = fitBounds(bounds, FOV, WIDTH / HEIGHT, DIRECTION, BOUNDS_MARGIN);
    const camera = new THREE.PerspectiveCamera(FOV, WIDTH / HEIGHT, 0.5, 5000);
    camera.position
      .copy(DIRECTION)
      .multiplyScalar(distance)
      .add(new THREE.Vector3(target.x, 0, target.z));
    camera.lookAt(target.x, 0, target.z);
    camera.updateMatrixWorld(true);
    const screen = (x: number, z: number): { x: number; y: number } => {
      const p = new THREE.Vector3(x, 0, z).project(camera);
      return { x: ((p.x + 1) / 2) * WIDTH, y: ((1 - p.y) / 2) * HEIGHT };
    };
    // Every corner of the bounds is in view.
    for (const x of [bounds.minX, bounds.maxX]) {
      for (const z of [bounds.minZ, bounds.maxZ]) {
        const p = screen(x, z);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(WIDTH);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(HEIGHT);
      }
    }
    // Every building with a real footprint (not the gate markers) is readable.
    for (const b of layout.buildings.filter((b) => b.type !== 'gate')) {
      const hx = b.size.width / 2;
      const hz = b.size.depth / 2;
      const xs = [
        screen(b.position.x - hx, b.position.z - hz),
        screen(b.position.x + hx, b.position.z - hz),
        screen(b.position.x - hx, b.position.z + hz),
        screen(b.position.x + hx, b.position.z + hz),
      ].map((p) => p.x);
      expect(Math.max(...xs) - Math.min(...xs), b.id).toBeGreaterThanOrEqual(40);
    }
  });

  it('starts the phone on HQ: HQ in the middle of the screen, closer than the whole town', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3', 'a/f4']);
    const hq = layout.buildings.find((b) => b.type === 'hq')!;
    const aspect = 390 / 844;
    const { target, distance } = fitHq(hq.position, FOV, aspect, DIRECTION);
    expect(target).toEqual({ x: hq.position.x, z: hq.position.z });
    const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.5, 5000);
    camera.position
      .copy(DIRECTION)
      .multiplyScalar(distance)
      .add(new THREE.Vector3(target.x, 0, target.z));
    camera.lookAt(target.x, 0, target.z);
    camera.updateMatrixWorld(true);
    const centre = new THREE.Vector3(hq.position.x, 0, hq.position.z).project(camera);
    expect(Math.abs(centre.x)).toBeLessThan(0.01);
    expect(Math.abs(centre.y)).toBeLessThan(0.01);
    // HQ's whole footprint is on the phone's screen.
    for (const dx of [-1, 1]) {
      for (const dz of [-1, 1]) {
        const p = new THREE.Vector3(hq.position.x + (dx * hq.size.width) / 2, 0, hq.position.z + (dz * hq.size.depth) / 2).project(camera);
        expect(Math.abs(p.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(p.y)).toBeLessThanOrEqual(1);
      }
    }
    const town = fitBounds(townBounds(layout), FOV, aspect, DIRECTION, BOUNDS_MARGIN);
    expect(distance).toBeLessThan(town.distance);
  });
});
