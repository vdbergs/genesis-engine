import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FrameStats } from './frame-stats';
import { QualitySettings, type Quality } from './quality-settings';
import { palette } from './palette';
import { createPaintlyMaterial } from './materials';
import { EffectsComposer } from './effects';

/** Frame, scene, and quality stats read by QA's Playwright checks. */
export interface GenesisStats {
  frames: number;
  fps: number;
  drawCalls: number;
  quality: Quality;
}

declare global {
  interface Window {
    __genesis: GenesisStats;
  }
}

// Style guide palette from docs/visual/style-guide.md
const SKY = palette.skyDay;
const GROUND = palette.paper;
const SUN = palette.ochre;
const PAD = palette.paperShadow;

// The ground disc runs well past the fog so its edge is never visible.
const GROUND_RADIUS = 600;

const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas"]');
if (!canvas) throw new Error('world canvas missing from index.html');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 90, 260);

const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 1000);
camera.position.set(40, 32, 40);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
controls.enableDamping = true;
controls.minDistance = 10;
controls.maxDistance = 180;
// Stop just above the horizon so the camera never dips under the ground.
controls.maxPolarAngle = THREE.MathUtils.degToRad(82);
controls.update();

scene.add(new THREE.AmbientLight(0xffffff, 0.6));

const sun = new THREE.DirectionalLight(SUN, 2.2);
sun.position.set(60, 90, 30);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const shadowExtent = 80;
sun.shadow.camera.left = -shadowExtent;
sun.shadow.camera.right = shadowExtent;
sun.shadow.camera.top = shadowExtent;
sun.shadow.camera.bottom = -shadowExtent;
sun.shadow.camera.far = 250;
scene.add(sun);

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(GROUND_RADIUS, 64),
  new THREE.MeshLambertMaterial({ color: GROUND }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// HQ plinth
const hqPad = new THREE.Mesh(
  new THREE.CylinderGeometry(8, 8.6, 0.8, 48),
  new THREE.MeshLambertMaterial({ color: PAD }),
);
hqPad.position.y = 0.4;
hqPad.castShadow = true;
hqPad.receiveShadow = true;
scene.add(hqPad);

// Test scene: primitive shapes demonstrating the painterly style
const testShapes: THREE.Mesh[] = [];

// Box
const boxMat = createPaintlyMaterial({ color: palette.ochre, brushScale: 1.5 });
const box = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), boxMat);
box.position.set(-12, 2, -12);
box.castShadow = true;
box.receiveShadow = true;
scene.add(box);
testShapes.push(box);

// Sphere
const sphereMat = createPaintlyMaterial({ color: palette.terracotta, brushScale: 2.0 });
const sphere = new THREE.Mesh(new THREE.IcosahedronGeometry(3, 4), sphereMat);
sphere.position.set(12, 3, -12);
sphere.castShadow = true;
sphere.receiveShadow = true;
scene.add(sphere);
testShapes.push(sphere);

// Cylinder
const cylMat = createPaintlyMaterial({ color: palette.teal, brushScale: 1.8 });
const cylinder = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 6, 12), cylMat);
cylinder.position.set(-12, 3, 12);
cylinder.castShadow = true;
cylinder.receiveShadow = true;
scene.add(cylinder);
testShapes.push(cylinder);

// Torus (brass colored)
const torusMat = createPaintlyMaterial({ color: palette.brass, brushScale: 1.6 });
const torus = new THREE.Mesh(new THREE.TorusGeometry(3, 1, 8, 24), torusMat);
torus.position.set(12, 3, 12);
torus.castShadow = true;
torus.receiveShadow = true;
scene.add(torus);
testShapes.push(torus);

// Test shapes for rendering demonstration

function resize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const frameStats = new FrameStats();
const qualitySettings = new QualitySettings();
const effects = new EffectsComposer(renderer, scene, camera);
window.__genesis = { frames: 0, fps: 0, drawCalls: 0, quality: 'high' };

renderer.setAnimationLoop((now) => {
  controls.update();

  // Update quality based on FPS
  const stats = frameStats.tick(now);
  qualitySettings.updateFromFps(stats.fps, now);
  const quality = qualitySettings.getQuality();

  // Rotate test shapes gently
  testShapes.forEach((shape) => {
    shape.rotation.x += 0.005;
    shape.rotation.y += 0.008;
  });

  // Render with effects
  if (effects.isEnabled()) {
    effects.render();
  } else {
    renderer.render(scene, camera);
  }

  window.__genesis = { ...stats, drawCalls: renderer.info.render.calls, quality };
});

// Vite HMR: tear the old scene down so reloads don't stack render loops.
import.meta.hot?.dispose(() => {
  renderer.setAnimationLoop(null);
  window.removeEventListener('resize', resize);
  controls.dispose();
  effects.dispose();
  for (const mesh of [ground, hqPad, ...testShapes]) {
    mesh.geometry.dispose();
    if (Array.isArray(mesh.material)) {
      mesh.material.forEach((m) => m.dispose());
    } else {
      mesh.material.dispose();
    }
  }
  renderer.dispose();
});
