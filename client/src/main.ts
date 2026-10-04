import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FrameStats } from './frame-stats';
import { createFactoryScene, updateFactoryScene, type FactorySceneMesh } from './world/factory-scene';
import { busySnapshot } from '@world/fixtures';

/** Frame and scene stats read by QA's Playwright checks. */
export interface GenesisStats {
  frames: number;
  fps: number;
  drawCalls: number;
}

declare global {
  interface Window {
    __genesis: GenesisStats;
  }
}

const SKY = 0xbfd9d6;
const GROUND = 0x9fae84;
const SUN = 0xfff1d6;
const PAD = 0xd8cfb8;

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

const hqPad = new THREE.Mesh(
  new THREE.CylinderGeometry(8, 8.6, 0.8, 48),
  new THREE.MeshLambertMaterial({ color: PAD }),
);
hqPad.position.y = 0.4;
hqPad.castShadow = true;
hqPad.receiveShadow = true;
scene.add(hqPad);

const factoryScenes: FactorySceneMesh[] = [];
const snapshot = busySnapshot;

for (let i = 0; i < snapshot.factories.length; i++) {
  const factory = snapshot.factories[i];
  const angle = (i / snapshot.factories.length) * Math.PI * 2;
  const distance = 25;
  const x = Math.cos(angle) * distance;
  const z = Math.sin(angle) * distance;
  const factoryScene = createFactoryScene(factory, new THREE.Vector3(x, 0, z));
  scene.add(factoryScene.group);
  factoryScenes.push(factoryScene);
}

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
window.__genesis = { frames: 0, fps: 0, drawCalls: 0 };

let lastTime = 0;
renderer.setAnimationLoop((now) => {
  if (!lastTime) lastTime = now;
  const deltaTime = (now - lastTime) / 1000;
  lastTime = now;

  controls.update();

  for (let i = 0; i < snapshot.factories.length; i++) {
    const factory = snapshot.factories[i];
    updateFactoryScene(factoryScenes[i], factory, deltaTime);
  }

  renderer.render(scene, camera);
  window.__genesis = { ...frameStats.tick(now), drawCalls: renderer.info.render.calls };
});

import.meta.hot?.dispose(() => {
  renderer.setAnimationLoop(null);
  window.removeEventListener('resize', resize);
  controls.dispose();
  for (const mesh of [ground, hqPad]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
  renderer.dispose();
});
