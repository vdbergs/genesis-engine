import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { startWorldData } from './data';
import type { WorldState } from './data';
import { FrameStats } from './frame-stats';
import type { WorldSnapshot } from '@world/types';
import { createFactoryPanel } from './ui/factory-panel';
import { createHQPanel } from './ui/hq-panel';
import { createLimitPrompt } from './ui/limit-prompt';
import { createNeedsYouPrompt } from './ui/needs-you-prompt';
import { defaultCommandSender } from './commands';
import { mountHud } from './hud/hud';
import { fixtureSource } from './hud/source';
import { demoFactoryCount, withDemoFactories } from './world/demo';
import { WorldManager } from './world/manager';

/** Frame and scene stats read by QA's Playwright checks. */
export interface GenesisStats {
  frames: number;
  fps: number;
  drawCalls: number;
  /** Live GPU geometries and textures, to check removed buildings are disposed. */
  geometries: number;
  textures: number;
  /** Factory buildings in the scene and the selected one. */
  factories: number;
  selected: string | null;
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

// HQ and the factory buildings follow the store; `?factories=N` pads the town for perf checks.
const worldManager = new WorldManager(scene, camera, canvas);
const demoCount = demoFactoryCount(window.location.search);
const syncFactories = (): void =>
  worldManager.sync(withDemoFactories(worldData.store.getState().factories, demoCount));
const syncUsage = (): void => worldManager.setUsage(worldData.store.getState().usage);
const unsubscribeWorld = [
  worldData.store.subscribe('factories', syncFactories),
  worldData.store.subscribe('usage', syncUsage),
];
syncFactories();
syncUsage();

const genesis: GenesisStats = {
  frames: 0,
  fps: 0,
  drawCalls: 0,
  geometries: 0,
  textures: 0,
  factories: 0,
  selected: null,
  get world() {
    return worldData.store.getState();
  },
};
window.__genesis = genesis;

renderer.setAnimationLoop((now) => {
  controls.update();
  worldManager.update(now);
  renderer.render(scene, camera);
  Object.assign(genesis, frameStats.tick(now), {
    drawCalls: renderer.info.render.calls,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    factories: worldManager.factoryIds.length,
    selected: worldManager.selectedId,
  });
});

// Vite HMR: tear the old scene down so reloads don't stack render loops.
import.meta.hot?.dispose(() => {
  renderer.setAnimationLoop(null);
  unsubscribeWorld.forEach((off) => off());
  worldData.stop();
  window.removeEventListener('resize', resize);
  controls.dispose();
  worldManager.dispose();
  for (const mesh of [ground, hqPad]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
  renderer.dispose();
  unmountOverlays();
});

// HUD overlay: fixture-backed until the data layer lands (swap the source).
const hudRoot = document.getElementById('hud');
if (!hudRoot) throw new Error('#hud missing from index.html');
mountHud(
  hudRoot,
  fixtureSource(new URLSearchParams(location.search).get('fixture')),
);

// Initialize additional UI components that coexist with the HUD
const overlaysRoot = document.getElementById('overlays');
if (!overlaysRoot) throw new Error('#overlays missing from index.html');

// Create a command sender that uses the real world data connection
const commandSender: typeof defaultCommandSender = {
  async send(command: Record<string, unknown> & { type: string }) {
    // worldData.sendCommand accepts commands with same shape
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await worldData.sendCommand(command as any);
  },
};

let activeFactoryPanel: HTMLElement | null = null;
let activeFactoryListToggle: HTMLButtonElement | null = null;
let activeFactoryList: HTMLElement | null = null;
let selectedFactoryId: string | null = null;

function createFactoryList(snapshot: WorldSnapshot): { element: HTMLElement; cleanup: () => void } {
  const container = document.createElement('div');
  container.className = 'factory-list';
  container.setAttribute('role', 'listbox');

  const closeBtn = document.createElement('button');
  closeBtn.className = 'factory-list-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close factory list');
  closeBtn.textContent = 'Close';
  container.appendChild(closeBtn);

  const listContainer = document.createElement('div');
  listContainer.className = 'factory-list-items';

  for (const factory of snapshot.factories) {
    const item = document.createElement('button');
    item.className = 'factory-list-item';
    item.type = 'button';
    item.dataset.factoryId = factory.id;
    item.textContent = factory.name;

    item.addEventListener('click', () => {
      selectedFactoryId = factory.id;
      updateFactoryPanel(snapshot, factory.id);
      activeFactoryList?.remove();
      activeFactoryList = null;
    });

    listContainer.appendChild(item);
  }

  container.appendChild(listContainer);

  closeBtn.addEventListener('click', () => {
    container.remove();
    activeFactoryList = null;
  });

  return {
    element: container,
    cleanup: () => {
      container.remove();
    },
  };
}

function updateFactoryPanel(snapshot: WorldSnapshot, factoryId: string): void {
  const factory = snapshot.factories.find((f) => f.id === factoryId);
  if (!factory) return;

  // Remove old panel if any
  if (activeFactoryPanel && activeFactoryPanel.parentNode) {
    overlaysRoot!.removeChild(activeFactoryPanel);
    activeFactoryPanel = null;
  }

  // Create new panel
  activeFactoryPanel = createFactoryPanel({
    factory,
    onClose: () => {
      if (activeFactoryPanel && activeFactoryPanel.parentNode) {
        overlaysRoot!.removeChild(activeFactoryPanel);
        activeFactoryPanel = null;
      }
    },
    sendCommand: commandSender,
  });
  overlaysRoot!.appendChild(activeFactoryPanel);
}

function updateUI(snapshot: WorldSnapshot): void {
  // Update HQ panel
  const existingHqPanel = overlaysRoot!.querySelector('.hq-panel');
  if (!existingHqPanel) {
    const hqPanel = createHQPanel({ sendCommand: commandSender });
    overlaysRoot!.appendChild(hqPanel);
  }

  // Create factory selector button if there are multiple factories
  if (snapshot.factories.length > 1 && !activeFactoryListToggle) {
    activeFactoryListToggle = document.createElement('button');
    activeFactoryListToggle.className = 'factory-selector-btn';
    activeFactoryListToggle.type = 'button';
    activeFactoryListToggle.textContent = 'Select Factory';
    activeFactoryListToggle.addEventListener('click', () => {
      if (activeFactoryList) {
        activeFactoryList.remove();
        activeFactoryList = null;
      } else {
        const list = createFactoryList(snapshot);
        overlaysRoot!.appendChild(list.element);
        activeFactoryList = list.element;
      }
    });
    overlaysRoot!.appendChild(activeFactoryListToggle);
  }

  // Show factory panel (default to first, or selected one)
  if (snapshot.factories.length > 0) {
    const factoryId = selectedFactoryId || snapshot.factories[0].id;
    // Always update the factory panel to reflect current state
    updateFactoryPanel(snapshot, factoryId);
  }

  // Show limit prompt if awaiting CEO
  if (snapshot.hq.usage.awaitingCEO) {
    const existingPrompt = overlaysRoot!.querySelector('[role="dialog"]');
    if (!existingPrompt) {
      const limitPrompt = createLimitPrompt({
        usage: snapshot.hq.usage,
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        sendCommand: commandSender,
      });
      overlaysRoot!.appendChild(limitPrompt.element);
      limitPrompt.show();
    }
  }

  // Show needs-you prompt if applicable
  const needsYouFactory = snapshot.factories.find((f) => f.nameplate === 'needs-you');
  if (needsYouFactory) {
    const firstAgent = needsYouFactory.zones[0]?.agents[0];
    if (firstAgent?.currentIssue) {
      const existingNeedsYou = overlaysRoot!.querySelector('[data-testid="needs-you-prompt"]');
      if (!existingNeedsYou) {
        const needsYouPrompt = createNeedsYouPrompt({
          issueNumber: firstAgent.currentIssue,
          issueTitle: 'Sample issue needing intervention',
          factoryName: needsYouFactory.name,
          factoryTier: needsYouFactory.tier,
          maxRungIndex:
            needsYouFactory.tier === 'bronze'
              ? 0
              : needsYouFactory.tier === 'silver'
                ? 2
                : 3,
          sendCommand: commandSender,
        });
        overlaysRoot!.appendChild(needsYouPrompt.element);
        needsYouPrompt.show();
      }
    }
  }
}

function unmountOverlays(): void {
  // Clean up overlays
  if (activeFactoryPanel && activeFactoryPanel.parentNode) {
    overlaysRoot!.removeChild(activeFactoryPanel);
  }
  if (activeFactoryListToggle && activeFactoryListToggle.parentNode) {
    overlaysRoot!.removeChild(activeFactoryListToggle);
  }
  if (activeFactoryList && activeFactoryList.parentNode) {
    overlaysRoot!.removeChild(activeFactoryList);
  }
}

function stateToSnapshot(state: WorldState): WorldSnapshot {
  return {
    schemaVersion: '1.0',
    generatedAt: state.generatedAt,
    hq: {
      usage: state.usage || {
        weeklyFraction: 0,
        weeklyResetsAtMs: Date.now(),
        fiveHourFraction: 0,
        fiveHourResetsAtMs: Date.now(),
        currentLimit: 0.5,
        alertLevel: 'green',
        awaitingCEO: false,
        headroomTokensSavedToday: 0,
      },
      proxyHealthy: state.proxyHealthy,
    },
    factories: state.factories,
    events: state.events,
  };
}

// Subscribe to world state changes to update UI
worldData.store.subscribe(null, () => {
  const state = worldData.store.getState();
  if (state.ready) {
    const snapshot = stateToSnapshot(state);
    updateUI(snapshot);
  }
});

// Initial render if already ready
const initialState = worldData.store.getState();
if (initialState.ready) {
  const initialSnapshot = stateToSnapshot(initialState);
  updateUI(initialSnapshot);
}
