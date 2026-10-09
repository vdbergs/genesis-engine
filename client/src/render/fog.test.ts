import { describe, expect, it } from 'vitest';
import { fogRange, viewReach } from './fog';

describe('fogRange', () => {
  it.each([60, 250, 500])('follows the camera distance %i', (d) => {
    expect(fogRange(d)).toEqual({ near: d * 1.2, far: d * 3 });
  });
});

describe('viewReach', () => {
  it.each([180, 450, 900])('reaches past the fog at max distance %i', (max) => {
    const { groundRadius, cameraFar } = viewReach(max);
    const { far } = fogRange(max);
    expect(groundRadius).toBeGreaterThanOrEqual(2000);
    expect(groundRadius).toBeGreaterThan(far);
    expect(cameraFar).toBeGreaterThan(far);
  });
});
