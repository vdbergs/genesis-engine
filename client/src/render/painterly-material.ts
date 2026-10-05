/**
 * The shared painterly material: toon-ramped diffuse in 3 bands, with
 * brush-stroke noise breaking up the band edges and a faint dry-brush texture
 * on the surface. Colours come from the style-guide palette tokens (GE).
 */
import * as THREE from 'three';

/** Ramp values for each tonal band, dark to light (style guide: 3 bands). */
export const BAND_LEVELS = [0.55, 0.8, 1] as const;

let ramp: THREE.DataTexture | null = null;

/** One shared 3-step gradient map for every painterly material. */
export function bandRamp(): THREE.DataTexture {
  if (ramp) return ramp;
  const data = new Uint8Array(BAND_LEVELS.length * 4);
  BAND_LEVELS.forEach((level, i) => {
    const v = Math.round(level * 255);
    data.set([v, v, v, 255], i * 4);
  });
  ramp = new THREE.DataTexture(data, BAND_LEVELS.length, 1, THREE.RGBAFormat);
  ramp.minFilter = THREE.NearestFilter;
  ramp.magFilter = THREE.NearestFilter;
  ramp.generateMipmaps = false;
  ramp.needsUpdate = true;
  return ramp;
}

const NOISE_GLSL = /* glsl */ `
varying vec3 vBrushPos;
float brushHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float brushNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(brushHash(i), brushHash(i + vec2(1.0, 0.0)), f.x),
    mix(brushHash(i + vec2(0.0, 1.0)), brushHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
// Stretched along one direction so the noise reads as strokes, not speckle.
float brushStroke(vec3 p) {
  vec2 q = vec2(p.x * 0.9 + p.y * 0.5, p.z * 0.9 + p.y * 0.5 + p.x * 0.2);
  return brushNoise(q * vec2(1.5, 6.0)) * 0.6 + brushNoise(q * vec2(3.0, 14.0)) * 0.4;
}
`;

/** Painterly material for a palette colour (a `GE` token). Every mesh gets its material here. */
export function createPainterlyMaterial(
  color: number,
  params: THREE.MeshToonMaterialParameters = {},
): THREE.MeshToonMaterial {
  const material = new THREE.MeshToonMaterial({ color, gradientMap: bandRamp(), ...params });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec3 vBrushPos;\nvoid main() {')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvBrushPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${NOISE_GLSL}\nvoid main() {`)
      // Dry-brush texture on the surface colour.
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float stroke = brushStroke(vBrushPos);
diffuseColor.rgb *= 0.93 + 0.14 * stroke;`,
      )
      // Nudge the light value by the stroke so band edges wobble.
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
reflectedLight.directDiffuse *= 0.85 + 0.3 * smoothstep(0.25, 0.75, stroke);`,
      );
  };
  material.customProgramCacheKey = () => 'painterly';
  return material;
}
