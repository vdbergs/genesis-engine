import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { startWorldData } from './data';
import type { WorldState } from './data';
import { FrameStats } from './frame-stats';
import { mountHud } from './hud/hud';
import { fixtureSource } from './hud/source';

/** Frame and scene stats read by QA's Playwright checks. */
export interface GenesisStats {
  frames: number;
  fps: number;
  drawCalls: number;
  /** Current world store state, for QA. */
  readonly world: WorldState;
}

declare global {
  interface Window {
    __genesis: GenesisStats;
  }
}

// Placeholder palette until the style guide (docs/visual/) lands: warm paper
// sky, muted sage ground, soft late-afternoon sun.
const SKY = 0xe9dcc3;
const GROUND = 0x9fae84;
const SUN = 0xfff1d6;
const PAD = 0xd8cfb8;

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

const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000);
camera.position.set(40, 32, 40);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
controls.enableDamping = true;
controls.minDistance = 10;
controls.maxDistance = 180;
// Stop just above the horizon so the camera never dips under the ground.
controls.maxPolarAngle = THREE.MathUtils.degToRad(82);
controls.update();

scene.add(new THREE.AmbientLight(0xffffff, 0.9));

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

// Low plinth marking where HQ will stand; gives the orbit a reference point.
const hqPad = new THREE.Mesh(
  new THREE.CylinderGeometry(8, 8.6, 0.8, 48),
  new THREE.MeshLambertMaterial({ color: PAD }),
);
hqPad.position.y = 0.4;
hqPad.castShadow = true;
hqPad.receiveShadow = true;
scene.add(hqPad);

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
const worldData = startWorldData(window.location.search);
const genesis: GenesisStats = {
  frames: 0,
  fps: 0,
  drawCalls: 0,
  get world() {
    return worldData.store.getState();
  },
};
window.__genesis = genesis;

renderer.setAnimationLoop((now) => {
  controls.update();
  renderer.render(scene, camera);
  Object.assign(genesis, frameStats.tick(now), { drawCalls: renderer.info.render.calls });
});

// Vite HMR: tear the old scene down so reloads don't stack render loops.
import.meta.hot?.dispose(() => {
  renderer.setAnimationLoop(null);
  worldData.stop();
  window.removeEventListener('resize', resize);
  controls.dispose();
  for (const mesh of [ground, hqPad]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
  renderer.dispose();
});

// HUD overlay: fixture-backed until the data layer lands (swap the source).
const hudRoot = document.getElementById('hud');
if (!hudRoot) throw new Error('#hud missing from index.html');
const unmountHud = mountHud(
  hudRoot,
  fixtureSource(new URLSearchParams(location.search).get('fixture')),
);
import.meta.hot?.dispose(unmountHud);
