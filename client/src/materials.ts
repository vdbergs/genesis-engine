/**
 * Painterly materials with toon shading and brush-stroke texture.
 * All meshes in the scene use this shared material factory.
 */

import * as THREE from 'three';
import {
  paintlyVertexShader,
  paintlyFragmentShader,
  generateBrushStrokeTexture,
  generateGrainTexture,
} from './shaders';

let brushStrokeTexture: THREE.Texture | null = null;
let grainTexture: THREE.Texture | null = null;

/**
 * Create or reuse the brush-stroke noise texture.
 */
function getBrushStrokeTexture(): THREE.Texture {
  if (!brushStrokeTexture) {
    const canvas = new THREE.CanvasTexture(new Uint8ClampedArray(generateBrushStrokeTexture(256)));
    canvas.wrapS = THREE.RepeatWrapping;
    canvas.wrapT = THREE.RepeatWrapping;
    brushStrokeTexture = canvas;
  }
  return brushStrokeTexture;
}

/**
 * Create or reuse the grain texture for post-processing.
 */
export function getGrainTexture(): THREE.Texture {
  if (!grainTexture) {
    const canvas = new THREE.CanvasTexture(new Uint8ClampedArray(generateGrainTexture(256)));
    canvas.wrapS = THREE.RepeatWrapping;
    canvas.wrapT = THREE.RepeatWrapping;
    grainTexture = canvas;
  }
  return grainTexture;
}

interface PaintlyMaterialParams {
  color: number;
  lightDir?: THREE.Vector3;
  lightColor?: THREE.Color;
  ambientColor?: THREE.Color;
  brushScale?: number;
}

/**
 * Create a painterly toon-shaded material with brush-stroke texture.
 */
export function createPaintlyMaterial(params: PaintlyMaterialParams): THREE.ShaderMaterial {
  const {
    color,
    lightDir = new THREE.Vector3(1, 2, 1).normalize(),
    lightColor = new THREE.Color(0xfff1d6),
    ambientColor = new THREE.Color(0xd4c5ae),
    brushScale = 2.0,
  } = params;

  const c = new THREE.Color(color);

  return new THREE.ShaderMaterial({
    vertexShader: paintlyVertexShader,
    fragmentShader: paintlyFragmentShader,
    uniforms: {
      uColor: { value: c },
      uLightDir: { value: lightDir },
      uLightColor: { value: lightColor },
      uAmbientColor: { value: ambientColor },
      uBrushStroke: { value: getBrushStrokeTexture() },
      uBrushScale: { value: brushScale },
    },
  });
}

/**
 * Create a simple lambert material for fallback (used for non-custom meshes).
 */
export function createLambertMaterial(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}
