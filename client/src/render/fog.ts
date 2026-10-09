/** Fog distances for a camera `distance` from its target: the town in view stays clear. */
export function fogRange(distance: number): { near: number; far: number } {
  return { near: distance * 1.2, far: distance * 3 };
}

/** Ground disc radius and camera far plane, both beyond the fog's far at the furthest zoom. */
export function viewReach(maxDistance: number): { groundRadius: number; cameraFar: number } {
  const reach = fogRange(maxDistance).far * 1.5;
  return { groundRadius: Math.max(2000, reach), cameraFar: Math.max(1000, reach) };
}
