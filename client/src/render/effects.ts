/**
 * Post-processing: soft ink outlines (depth-edge detection), a screen-fixed
 * paper grain overlay and a gentle colour grade. Two full-screen passes plus
 * the final output (style guide: at most 2 passes).
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GE } from '../world/palette';
import type { FxSettings } from './quality';

/** Grain strength over the scene (style guide: about 6%). */
export const GRAIN_STRENGTH = 0.06;

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const OUTLINE_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform vec2 resolution;
uniform float cameraNear;
uniform float cameraFar;
uniform vec3 inkColor;
uniform float thickness;
varying vec2 vUv;

float linearDepth(vec2 uv) {
  float z = texture2D(tDepth, uv).x * 2.0 - 1.0;
  return (2.0 * cameraNear * cameraFar) / (cameraFar + cameraNear - z * (cameraFar - cameraNear));
}
float wobble(vec2 p) {
  return sin(p.x * 0.045 + sin(p.y * 0.031) * 2.0) * 0.5 + sin(p.y * 0.052 + p.x * 0.017) * 0.5;
}
void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  // Slightly wobbly sample offsets so the line is hand-drawn rather than ruled.
  vec2 px = thickness / resolution;
  vec2 w = vec2(wobble(gl_FragCoord.xy), wobble(gl_FragCoord.yx + 17.0)) * 0.35 * px;
  float c = linearDepth(vUv);
  float l = linearDepth(vUv + vec2(-px.x, 0.0) + w);
  float r = linearDepth(vUv + vec2(px.x, 0.0) + w);
  float u = linearDepth(vUv + vec2(0.0, px.y) + w);
  float d = linearDepth(vUv + vec2(0.0, -px.y) + w);
  // Relative depth step, so edges read the same near and far.
  float edge = max(max(abs(l - c), abs(r - c)), max(abs(u - c), abs(d - c))) / c;
  // Second difference catches creases where the surface bends but depth is continuous.
  float crease = abs(l + r - 2.0 * c) / c + abs(u + d - 2.0 * c) / c;
  float line = max(smoothstep(0.012, 0.05, edge), smoothstep(0.02, 0.08, crease) * 0.5);
  // Sky (far plane) is not outlined.
  line *= step(c, cameraFar * 0.9);
  gl_FragColor = vec4(mix(base.rgb, inkColor, line * 0.9), base.a);
}`;

const GRAIN_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec3 paperTint;
uniform float grainStrength;
uniform float gradeStrength;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec3 col = texture2D(tDiffuse, vUv).rgb;
  if (gradeStrength > 0.0) {
    // Gentle grade: ease saturation, warm the mids, lift the blacks toward paper.
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    vec3 graded = mix(vec3(luma), col, 0.92);
    graded = graded * vec3(1.03, 1.0, 0.95) + paperTint * 0.04;
    col = mix(col, graded, gradeStrength);
  }
  if (grainStrength > 0.0) {
    // Fixed to the screen: depends on the pixel, never the world.
    vec2 p = gl_FragCoord.xy;
    float fibres = valueNoise(p * vec2(0.9, 0.25)) * 0.5 + valueNoise(p * vec2(0.2, 0.8)) * 0.5;
    float g = (hash(p) * 0.5 + fibres * 0.5) - 0.5;
    col = mix(col, col * paperTint * 1.1, grainStrength * 1.5);
    col += g * grainStrength * 2.0;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

/** Full-screen shader pass; the outline pass also reads the scene depth. */
class ShaderFxPass extends Pass {
  readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(
    fragmentShader: string,
    uniforms: Record<string, THREE.IUniform>,
    private readonly usesDepth: boolean,
  ) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, ...uniforms },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    if (this.usesDepth) this.material.uniforms.tDepth.value = readBuffer.depthTexture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}

/** The composer plus its toggles; with every effect off it renders straight to the canvas. */
export class Effects {
  private readonly composer: EffectComposer;
  private readonly outline: ShaderFxPass;
  private readonly grain: ShaderFxPass;
  private readonly output: OutputPass;
  private readonly size = new THREE.Vector2(1, 1);
  private active = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    target.depthTexture = new THREE.DepthTexture(1, 1);
    this.composer = new EffectComposer(renderer, target);
    this.outline = new ShaderFxPass(
      OUTLINE_FRAG,
      {
        tDepth: { value: null },
        resolution: { value: this.size },
        cameraNear: { value: camera.near },
        cameraFar: { value: camera.far },
        inkColor: { value: new THREE.Color(GE.ink) },
        thickness: { value: 1.6 },
      },
      true,
    );
    this.grain = new ShaderFxPass(
      GRAIN_FRAG,
      {
        paperTint: { value: new THREE.Color(GE.paper) },
        grainStrength: { value: GRAIN_STRENGTH },
        gradeStrength: { value: 1 },
      },
      false,
    );
    this.output = new OutputPass();
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(this.outline);
    this.composer.addPass(this.grain);
    this.composer.addPass(this.output);
  }

  configure(fx: FxSettings): void {
    this.outline.enabled = fx.outlines;
    this.grain.material.uniforms.grainStrength.value = fx.grain ? GRAIN_STRENGTH : 0;
    this.grain.material.uniforms.gradeStrength.value = fx.grade ? 1 : 0;
    this.grain.enabled = fx.grain || fx.grade;
    this.active = fx.outlines || fx.grain || fx.grade;
  }

  setSize(width: number, height: number): void {
    const ratio = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(width, height);
    this.size.set(width * ratio, height * ratio);
  }

  render(): void {
    this.outline.material.uniforms.cameraNear.value = this.camera.near;
    this.outline.material.uniforms.cameraFar.value = this.camera.far;
    if (this.active) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.outline.dispose();
    this.grain.dispose();
    this.output.dispose();
    this.composer.dispose();
  }
}
