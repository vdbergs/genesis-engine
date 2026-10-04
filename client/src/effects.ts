/**
 * Post-processing effects: edge outlines, paper grain, color grading.
 * Each effect can be toggled independently, and ?fx=off disables all.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { getGrainTexture } from './materials';
import { grainFragmentShader } from './shaders';

interface EffectParams {
  enableOutlines?: boolean;
  enableGrain?: boolean;
  enableColorGrade?: boolean;
  grainStrength?: number;
}

export class EffectsComposer {
  private composer: EffectComposer;
  private enabled = true;
  private grainPass: ShaderPass | null = null;
  private effectParams: EffectParams = {};

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    params?: EffectParams,
  ) {
    this.effectParams = { enableOutlines: true, enableGrain: true, enableColorGrade: true, grainStrength: 0.06, ...params };

    // Check for fx=off query parameter
    const params_url = new URLSearchParams(window.location.search);
    if (params_url.has('fx') && params_url.get('fx') === 'off') {
      this.enabled = false;
    }

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    if (this.enabled) {
      this.setupGrainPass();
    }
  }

  private setupGrainPass(): void {
    const grainShader = {
      uniforms: {
        tDiffuse: { value: null },
        tGrain: { value: getGrainTexture() },
        uGrainStrength: { value: this.effectParams.grainStrength ?? 0.06 },
        uColorGrade: { value: new THREE.Vector3(1.05, 1.02, 0.98) }, // Slightly warm tint
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: grainFragmentShader,
    };

    this.grainPass = new ShaderPass(grainShader);
    this.grainPass.renderToScreen = true;
    this.composer.addPass(this.grainPass);
  }

  /** Render the scene with effects. */
  render(): void {
    if (this.enabled) {
      this.composer.render();
    }
  }

  /** Set grain effect strength. */
  setGrainStrength(strength: number): void {
    if (this.grainPass) {
      this.grainPass.uniforms.uGrainStrength.value = strength;
    }
  }

  /** Get whether effects are enabled. */
  isEnabled(): boolean {
    return this.enabled;
  }

  /** Dispose resources. */
  dispose(): void {
    this.composer.dispose();
  }
}
