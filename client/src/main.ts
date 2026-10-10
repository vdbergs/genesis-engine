import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { startWorldData } from './data';
import type { WorldState } from './data';
import type { WorldEvent, WorldSnapshot } from '@world/types';
import { FrameStats } from './frame-stats';
import { gaugeState } from './world/hq-state';
import { freshAlert } from './hud/alerts';
import { mountAgentPanel } from './hud/agent-panel';
import { mountConsole } from './hud/console';
import { mountReferencesPanel } from './hud/references-panel';
import { mountFactoryPanel } from './hud/factory-panel';
import { mountHqPanel } from './hud/hq-panel';
import { mountLegendPanel } from './hud/legend-panel';
import { mountProposalsPanel } from './hud/proposals-panel';
import { mountCeoChatPanel } from './hud/ceo-chat-panel';
import { mountBoardPanel } from './hud/board-panel';
import { mountReviewPanel, REVIEW_REFRESH_MS } from './hud/review-panel';
import { mountStaffPanel } from './hud/staff-panel';
import type { CommandSink } from './hud/controls';
import { mountLimitPrompt } from './hud/limit-prompt';
import { mountNeedsYouPrompt } from './hud/needs-you-prompt';
import { mountHud } from './hud/hud';
import { mountTourBar } from './tour/tour-bar';
import { storeSource } from './hud/source';
import { Effects } from './render/effects';
import { createPainterlyMaterial } from './render/painterly-material';
import {
  effectsFor,
  parseRenderOptions,
  presetFor,
  QualityMonitor,
  type Quality,
} from './render/quality';
import { createTestScene, disposeTestScene } from './render/test-scene';
import { demoFactoryCount, withDemoFactories } from './world/demo';
import { WorldManager, type LineDetail } from './world/manager';
import { BOUNDS_MARGIN, fitBounds, fitHq } from './world/camera-fit';
import { isPhoneLayout } from './hud/phone';
import { warehouseCrateIds } from './world/flights';
import { parseStyle } from './world/assets';
import { fogRange, viewReach } from './render/fog';
import { greyboxMaterials } from './world/greybox/palette';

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
  /** Render quality; drops to low on its own when fps stays under 45 for 3 s. */
  quality: Quality;
  setQuality(quality: Quality): void;
  /** Viewport pixel position of a factory building, for QA to click on. */
  factoryScreen(id: string): { x: number; y: number } | null;
  /** Viewport pixel position of HQ, for QA. */
  hqScreen(): { x: number; y: number } | null;
  /** Viewport position of the sign of the line working on `issue`, for QA. */
  lineScreen(issue: number): { x: number; y: number } | null;
  /** Current world store state, for QA. */
  readonly world: WorldState;
  /** Rescue and crew visitors on their way to, at or back from a zone, for QA. */
  readonly visits: { key: string; kind: string; phase: string; factory: string }[];
  /** Crew pawns tidying zones and the most clutter a zone shows, for QA. */
  readonly tidying: { crew: number; clutter: number };
  /** Replace the world with a snapshot, for QA (a fixture loop will overwrite it later). */
  applySnapshot(snapshot: WorldSnapshot): void;
  /** What HQ currently shows, for QA. */
  readonly hq: { ceo: string; baler: boolean; gauge: string };
  /** The warehouse crates, the plane's phase and its grounded sign, for QA. */
  readonly warehouse: { crates: number; overflow: number; planeCrates: number; plane: string; grounded: boolean };
  /** The labels and extra roads the greybox town shows, for QA. */
  readonly town: { labels: string[]; roads: number };
  /** Check bays drawn in the town, how many hold a check, and the queue outside, for QA. */
  readonly checks: { bays: number; occupied: number; queue: number };
  /** Every car on the streets and the cargo truck when it is out, for QA. */
  readonly cars: { id: string; x: number; z: number }[];
  /** Centre the camera on a ground point, as the owner's pan and zoom would, for QA. */
  lookAt(x: number, z: number, distance?: number): void;
  /** Fog distances, ground disc radius, camera far plane and camera distance, QA. */
  readonly view: { fogNear: number; fogFar: number; groundRadius: number; cameraFar: number; distance: number };
  /** Feed a world event through the store, for QA (a fixture flight, say). */
  applyEvent(event: WorldEvent): void;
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

// The ground disc is a unit circle scaled to run well past the furthest fog (see viewReach).

const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas"]');
if (!canvas) throw new Error('world canvas missing from index.html');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
// Phones and small screens get the light preset: no shadows, no outlines or grain, DPR capped at 2.
const renderOptions = parseRenderOptions(window.location.search);
// `?style=greybox|painterly`: greybox turns off outlines, grain and grade and flattens the ground.
const style = parseStyle(window.location.search);
const greybox = style === 'greybox';
const devicePreset = presetFor({
  touch: window.matchMedia('(pointer: coarse)').matches,
  width: window.innerWidth,
  pixelRatio: window.devicePixelRatio,
});
// An explicit `?quality=` pins the quality and keeps the shadows.
const shadows = renderOptions.autoQuality ? devicePreset.shadows : true;
renderer.setPixelRatio(devicePreset.pixelRatio);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 90, 260); // distances follow the camera, see updateFog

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
sun.castShadow = shadows;
sun.shadow.mapSize.set(2048, 2048);
const shadowExtent = 80;
sun.shadow.camera.left = -shadowExtent;
sun.shadow.camera.right = shadowExtent;
sun.shadow.camera.top = shadowExtent;
sun.shadow.camera.bottom = -shadowExtent;
sun.shadow.camera.far = 250;
scene.add(sun);

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(1, 64),
  greybox ? greyboxMaterials.ground : createPainterlyMaterial(GROUND),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
ground.scale.setScalar(viewReach(180).groundRadius);
scene.add(ground);

// Low plinth marking where HQ will stand; gives the orbit a reference point.
const hqPad = new THREE.Mesh(
  new THREE.CylinderGeometry(8, 8.6, 0.8, 48),
  greybox ? greyboxMaterials.floor : createPainterlyMaterial(PAD),
);
hqPad.position.y = 0.4;
hqPad.castShadow = true;
hqPad.receiveShadow = true;
scene.add(hqPad);

function resize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  effects.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

// Post-processing: outlines, paper grain and colour grade. `?fx=off` disables all of them;
// quality drops to low by itself when fps stays under 45 for 3 seconds.
const effects = new Effects(renderer, scene, camera);
// `?quality=` pins the quality; otherwise the device preset picks the starting point.
const startQuality = renderOptions.autoQuality ? devicePreset.quality : renderOptions.quality;
const qualityMonitor = new QualityMonitor(startQuality);
const applyQuality = (): void => {
  genesis.quality = qualityMonitor.quality;
  effects.configure(
    renderOptions.fxEnabled && !greybox
      ? effectsFor(qualityMonitor.quality, renderOptions.toggles)
      : { outlines: false, grain: false, grade: false },
  );
};

let testScene: ReturnType<typeof createTestScene> | null = null;
if (renderOptions.testScene) {
  testScene = createTestScene();
  scene.add(testScene);
}

// Until the owner moves the camera, a resize or rotation re-frames the town for the new aspect.
let cameraTouched = false;
controls.addEventListener('start', () => {
  cameraTouched = true;
});
window.addEventListener('resize', () => {
  resize();
  if (framed && !cameraTouched) frameTown();
});

const frameStats = new FrameStats();
const worldData = startWorldData(window.location.search);

// HQ and the factory buildings follow the store; `?factories=N` pads the town for perf checks.
const worldManager = new WorldManager(scene, camera, canvas, undefined, style);
worldManager.setLayoutSource((previous) => worldData.townLayout(previous));
const demoCount = demoFactoryCount(window.location.search);
// The camera looks from the south-east, HQ centred, from far enough that every factory fits.
const HOME_DIRECTION = new THREE.Vector3(1, 0.8, 1).normalize();
const HOME_MARGIN = 1.15;
const HOME_ELEVATION = Math.asin(HOME_DIRECTION.y);
function frameTown(): void {
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const halfFovX = Math.atan(Math.tan(halfFov) * camera.aspect);
  const bounds = worldManager.townBoundsRect;
  let fitted: number;
  let target = { x: 0, z: 0 };
  if (bounds) {
    // The greybox town is a block of streets: fit its bounds at the current aspect.
    ({ target, distance: fitted } = fitBounds(bounds, camera.fov, camera.aspect, HOME_DIRECTION, BOUNDS_MARGIN));
  } else {
    const radius = worldManager.townRadius * HOME_MARGIN;
    // Sideways the ground circle spans its full width; seen from above at an angle it is
    // squashed vertically, and its near edge (closer to the camera) sets the height.
    const across = radius / Math.sin(halfFovX);
    const down = radius * Math.cos(HOME_ELEVATION) + (radius * Math.sin(HOME_ELEVATION)) / Math.tan(halfFov);
    fitted = Math.max(across, down, 60);
  }
  // A big town must still fit: let the owner zoom out a bit past the framing, and see that far.
  controls.maxDistance = Math.max(180, fitted * 1.5);
  const reach = viewReach(controls.maxDistance);
  camera.far = reach.cameraFar;
  ground.scale.setScalar(reach.groundRadius);
  // The phone starts close on HQ; the owner can still zoom out to the whole town.
  const hq = worldManager.hqCentre;
  if (bounds && hq && isPhoneLayout()) ({ target, distance: fitted } = fitHq(hq, camera.fov, camera.aspect, HOME_DIRECTION));
  camera.updateProjectionMatrix();
  controls.target.set(target.x, 0, target.z);
  camera.position.copy(HOME_DIRECTION).multiplyScalar(fitted).add(controls.target);
  controls.update();
}
// Frame once, when the first factories arrive; after that the owner's camera is theirs.
let framed = false;
const syncGate = (): void => {
  const { gateClosed, runningAtDrain } = worldData.store.getState();
  worldManager.setGate(gateClosed, runningAtDrain);
  worldManager.setHeld(worldData.store.getState().held);
  worldManager.setHeadroomDown(worldData.store.getState().headroomDownSince);
  const pending = worldData.store.getState().pendingChanges;
  worldManager.setRestartDue(pending?.due ? pending.count : null);
};
const syncFactories = (): void => {
  syncGate();
  worldManager.sync(withDemoFactories(worldData.store.getState().factories, demoCount));
  if (!framed && worldManager.factoryIds.length > 0) {
    framed = true;
    frameTown();
  }
};
const syncUsage = (): void => worldManager.setUsage(worldData.store.getState().usage);
let binRestored = false;
const syncProxy = (): void => {
  const { proxyHealthy, warehouse, nextDeparture, pendingCrates, recyclingBin } = worldData.store.getState();
  // The bin's count comes with the first snapshot; later live rejections add to it.
  if (!binRestored && recyclingBin !== undefined) {
    binRestored = true;
    worldManager.restoreRecyclingBin(recyclingBin);
  }
  worldManager.setProxyHealthy(proxyHealthy);
  syncGate();
  // Until the board has loaded, the snapshot's count stands in; after that the board's crates rule.
  if (!boardLoaded) worldManager.setWarehouse(warehouse);
  worldManager.setNextFlight(nextDeparture, pendingCrates);
};
let boardLoaded = false;
// A usage_alert that arrives live rings the CEO's phone; alerts in a snapshot are history.
let lastAlertAt = -Infinity;
const ringOnAlert = (): void => {
  const alert = freshAlert(worldData.store.getState(), lastAlertAt);
  if (!alert) return;
  lastAlertAt = alert.timestamp;
  worldManager.alert();
};
// Live compact and clear events send the cleaning crew; events in a snapshot are history.
let lastCrewEventAt = -Infinity;
const sendCrew = (): void => {
  const { generatedAt, events } = worldData.store.getState();
  const after = Math.max(lastCrewEventAt, generatedAt);
  const fresh = events.filter(
    (e) =>
      ((e.kind === 'compact' || e.kind === 'clear' || e.kind === 'flight') && e.timestamp > after) ||
      // A check's queue, start and end can share a millisecond; the bays ignore a repeat of one they saw.
      (e.kind === 'check_slot' && e.timestamp >= after) ||
      // A rejection in the snapshot is already in the restored bin count; only newer ones send a figure.
      (e.kind === 'proposal_rejected' && e.timestamp > after),
  );
  for (const e of fresh.reverse()) {
    lastCrewEventAt = Math.max(lastCrewEventAt, e.timestamp);
    worldManager.handleEvent(e);
  }
  // Laya's desk counts every decision once, the snapshot's history too; only newer ones flash it.
  for (const e of events.filter((x) => x.kind === 'laya_decision').reverse()) {
    worldManager.handleEvent(e, performance.now(), e.timestamp <= after);
  }
};
const unsubscribeWorld = [
  worldData.store.subscribe('factories', syncFactories),
  worldData.store.subscribe('usage', syncUsage),
  worldData.store.subscribe('hq', syncProxy),
  worldData.store.subscribe('events', ringOnAlert),
  worldData.store.subscribe('events', sendCrew),
];
// The board says which tickets are still being built: their workers stay at the factory.
// Re-read it every few seconds and soon after a live event (a pick, a verdict) moves a card.
const syncBoard = (): void => {
  worldData.board.board().then(
    (board) => {
      worldManager.setBoard(board);
      boardLoaded = true;
      // A board read can predate the flight that is taking off; the crates are on the plane then.
      if (worldManager.flight.phase === 'parked') worldManager.setWarehouseCrates(warehouseCrateIds(board));
    },
    () => {},
  );
};
// Every live snapshot (a reconnect included) reconciles the crates with the board.
unsubscribeWorld.push(worldData.store.subscribe('hq', syncBoard));
const boardTimer = setInterval(syncBoard, 5000);
let worldBoardNudge: ReturnType<typeof setTimeout> | null = null;
unsubscribeWorld.push(
  worldData.store.subscribe('events', () => {
    if (worldBoardNudge) return;
    worldBoardNudge = setTimeout(() => {
      worldBoardNudge = null;
      syncBoard();
    }, 300);
  }),
);
// The board snapshot from the town feed re-reads the board; setBoard stays the one owner of ticket positions.
unsubscribeWorld.push(
  worldData.onSceneCommands((commands) => {
    if (commands.some((c) => c.type === 'place-ticket')) syncBoard();
  }),
);
syncFactories();
syncUsage();
syncProxy();
syncBoard();
// The staff at work tell a line it is running tests; re-read alongside the board.
const syncStaff = (): void => {
  worldData.staff.view().then(
    (view) => worldManager.setStaff(view.working),
    () => {},
  );
};
unsubscribeWorld.push(worldData.store.subscribe('hq', syncStaff));
const staffTimer = setInterval(syncStaff, 5000);
let worldStaffNudge: ReturnType<typeof setTimeout> | null = null;
unsubscribeWorld.push(
  worldData.store.subscribe('events', () => {
    if (worldStaffNudge) return;
    worldStaffNudge = setTimeout(() => {
      worldStaffNudge = null;
      syncStaff();
    }, 300);
  }),
);
syncStaff();

const genesis: GenesisStats = {
  frames: 0,
  fps: 0,
  drawCalls: 0,
  geometries: 0,
  textures: 0,
  factories: 0,
  selected: null,
  quality: startQuality,
  setQuality: (quality) => {
    qualityMonitor.set(quality);
    applyQuality();
  },
  factoryScreen: (id) => worldManager.screenPosition(id),
  hqScreen: () => worldManager.hqScreenPosition(),
  lineScreen: (issue) => worldManager.lineScreenPosition(issue),
  get world() {
    return worldData.store.getState();
  },
  get visits() {
    return worldManager.visits;
  },
  get tidying() {
    return worldManager.tidying;
  },
  applySnapshot: (snapshot) => worldData.store.applySnapshot(snapshot),
  applyEvent: (event) => worldData.store.applyEvent(event),
  get warehouse() {
    const { crates, overflow, planeCrates, phase, grounded } = worldManager.flight;
    return { crates, overflow, planeCrates, plane: phase, grounded };
  },
  get town() {
    return worldManager.townDecor;
  },
  get checks() {
    let bays = 0;
    scene.traverseVisible((o) => {
      if (o.userData.entityType === 'check-bay') bays += 1;
    });
    const { occupied, queue } = worldManager.checkBays;
    return { bays, occupied, queue: queue.length };
  },
  get cars() {
    return worldManager.carPositions;
  },
  lookAt: (x, z, distance) => {
    cameraTouched = true;
    const offset = camera.position.clone().sub(controls.target);
    if (distance !== undefined) offset.setLength(distance);
    controls.target.set(x, 0, z);
    camera.position.copy(controls.target).add(offset);
    controls.update();
  },
  get view() {
    const fog = scene.fog as THREE.Fog;
    return {
      fogNear: fog.near,
      fogFar: fog.far,
      groundRadius: ground.scale.x,
      cameraFar: camera.far,
      distance: camera.position.distanceTo(controls.target),
    };
  },
  get hq() {
    const { hq } = worldManager;
    return {
      ceo: hq.ceoState,
      baler: hq.balerRunning,
      gauge: gaugeState(worldData.store.getState().usage),
    };
  },
};
window.__genesis = genesis;
resize();
// The first framing ran before the canvas had its real aspect ratio.
if (framed) frameTown();
applyQuality();

// The fog tracks the camera's distance from its target, so the town in view is always clear.
function updateFog(): void {
  const fog = scene.fog as THREE.Fog;
  ({ near: fog.near, far: fog.far } = fogRange(camera.position.distanceTo(controls.target)));
}
updateFog();

let lastTourFrame: number | null = null;
function frame(now: number): void {
  if (worldData.tour) {
    // A long gap (a hidden tab) must not skip steps the owner wanted to watch.
    worldData.tour.tick(Math.min(now - (lastTourFrame ?? now), 250));
    lastTourFrame = now;
  }
  controls.update();
  updateFog();
  worldManager.update(now);
  effects.render();
  Object.assign(genesis, frameStats.tick(now), {
    drawCalls: renderer.info.render.calls,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    factories: worldManager.factoryIds.length,
    selected: worldManager.selectedId,
  });
  if (renderOptions.autoQuality && qualityMonitor.update(genesis.fps, now) !== genesis.quality) {
    applyQuality();
  }
}

// No rendering while the tab is hidden (a locked phone, another tab).
const onVisibility = (): void => {
  renderer.setAnimationLoop(document.hidden ? null : frame);
};
document.addEventListener('visibilitychange', onVisibility);
onVisibility();

// Vite HMR: tear the old scene down so reloads don't stack render loops.
import.meta.hot?.dispose(() => {
  renderer.setAnimationLoop(null);
  document.removeEventListener('visibilitychange', onVisibility);
  unsubscribeWorld.forEach((off) => off());
  clearInterval(boardTimer);
  clearInterval(staffTimer);
  if (worldBoardNudge) clearTimeout(worldBoardNudge);
  worldData.stop();
  window.removeEventListener('resize', resize);
  controls.dispose();
  worldManager.dispose();
  effects.dispose();
  if (testScene) disposeTestScene(testScene);
  for (const mesh of [ground, hqPad]) {
    mesh.geometry.dispose();
    if (mesh.material !== greyboxMaterials.ground && mesh.material !== greyboxMaterials.floor) {
      mesh.material.dispose();
    }
  }
  renderer.dispose();
});

// HUD overlay: reads the same store as the world (`?fixture=` plays demo data into it).
const hudRoot = document.getElementById('hud');
if (!hudRoot) throw new Error('#hud missing from index.html');
let reopenLimitPrompt = (): void => {};
const unmountHud = mountHud(hudRoot, storeSource(worldData.store), () => reopenLimitPrompt(), {
  fetchSavings: () => worldData.savings(),
  townFeed: worldData.town,
});
import.meta.hot?.dispose(unmountHud);

// The sign-off tour (`?tour`): a caption bar with pause, step and restart.
if (worldData.tour) {
  const tourBar = mountTourBar(hudRoot, worldData.tour);
  import.meta.hot?.dispose(() => tourBar.destroy());
}

// Manager's console: edit models, roles, tiers and limits (HQ button or Shift+M).
const managerConsole = mountConsole(hudRoot, { api: worldData.config, store: worldData.store, board: worldData.board });
import.meta.hot?.dispose(() => managerConsole.destroy());

// Reference board: upload an image plus a note; the CEO turns it into a brief and issues.
const referencesPanel = mountReferencesPanel(hudRoot, worldData.references);
import.meta.hot?.dispose(() => referencesPanel.destroy());

// Right-click panel: what the agents in a factory are doing, in plain words.
const agentPanel = mountAgentPanel(hudRoot, worldData.store, canvas);

// Factory panel, HQ controls and the limit / needs-you prompts send commands through the data layer.
const sink: CommandSink = {
  // A refused command resolves with `ok: false`; the panels treat it as a failed send.
  send: async (command) => {
    const result = await worldData.sendCommand(command);
    if (result && result.ok === false) {
      throw new Error(`${result.error.command}: ${result.error.reason}`);
    }
    return result;
  },
};
const factoryPanel = mountFactoryPanel(hudRoot, worldData.store, sink, canvas);
const proposalsPanel = mountProposalsPanel(hudRoot, worldData.store, sink, worldData.board);
const ceoChatPanel = mountCeoChatPanel(hudRoot, worldData.ceoChat);
// The local board: tickets by column, the warehouse and the next flight.
const boardPanel = mountBoardPanel(hudRoot, worldData.board);
// Live events (a pick, a verdict, a merge, a flight) move cards: an open board re-reads at once.
// Moves without an event (e.g. Planning to Planning review) show on its 5-second re-read.
let boardNudge: ReturnType<typeof setTimeout> | null = null;
const unsubscribeBoard = worldData.store.subscribe('events', () => {
  if (boardNudge || !boardPanel.isOpen()) return;
  boardNudge = setTimeout(() => {
    boardNudge = null;
    boardPanel.refresh();
  }, 300);
});
// Staff: every agent at work and its live terminal. A live event (a pick, a verdict) changes
// who is working, so an open list re-reads at once; it also re-reads every 3 seconds.
const staffPanel = mountStaffPanel(hudRoot, worldData.staff);
let staffNudge: ReturnType<typeof setTimeout> | null = null;
const unsubscribeStaff = worldData.store.subscribe('events', () => {
  if (staffNudge || !staffPanel.isOpen()) return;
  staffNudge = setTimeout(() => {
    staffNudge = null;
    staffPanel.refresh();
  }, 300);
});
// Reviews: visuals sent to the owner. The HQ button shows how many are open.
const reviewPanel = mountReviewPanel(hudRoot, worldData.reviews, { onCount: (n) => hqPanel.setReviewCount(n) });
const hqPanel = mountHqPanel(
  hudRoot,
  worldData.store,
  sink,
  (id) => {
    worldManager.select(id);
    factoryPanel.open(id);
  },
  () => proposalsPanel.open(),
  () => ceoChatPanel.open(),
  () => boardPanel.open(),
  () => staffPanel.open(),
  () => reviewPanel.open(),
);
reviewPanel.refresh();
// What is live: the server's build time and commit, read once (it restarts on every build).
fetch('/api/health')
  .then((response) => response.json() as Promise<{ build?: { builtAt: number; commit: string } }>)
  .then((health) => {
    if (health.build) hqPanel.setBuild(health.build);
  })
  .catch(() => undefined);
// The Reviews count follows the open requests: re-read every few seconds and on live events.
const reviewTimer = setInterval(() => reviewPanel.refresh(), REVIEW_REFRESH_MS);
const legendPanel = mountLegendPanel(hudRoot, worldData.store, worldManager);
const limitPrompt = mountLimitPrompt(hudRoot, worldData.store, sink);
// The paused badge brings the raise options back after Esc.
reopenLimitPrompt = () => limitPrompt.reopen();
const needsYouPrompt = mountNeedsYouPrompt(hudRoot, worldData.store, sink, async () => {
  const { config } = await worldData.config.getConfig();
  return { escalation: config.escalation, tiers: config.tiers };
});
const onSelect = (e: Event): void => {
  const id = (e as CustomEvent<{ factoryId: string | null }>).detail.factoryId;
  if (id) factoryPanel.open(id, { focus: false });
  else factoryPanel.close();
};
worldManager.addEventListener('select', onSelect);
// A click on a busy line's sign opens the Staff board on that ticket.
worldManager.addEventListener('line', (e) => staffPanel.open((e as CustomEvent<LineDetail>).detail.issue));
canvas.tabIndex = 0;
canvas.setAttribute(
  'aria-label',
  'Factory view. Left and right arrows choose a factory; Enter or Shift+F10 opens its agent panel.',
);

let rightDownAt: { x: number; y: number } | null = null;
const onCanvasPointerDown = (e: PointerEvent): void => {
  rightDownAt = e.button === 2 ? { x: e.clientX, y: e.clientY } : null;
};
const onCanvasContextMenu = (e: MouseEvent): void => {
  // Never the browser's own menu over the canvas.
  e.preventDefault();
  const down = rightDownAt;
  rightDownAt = null;
  // A right-drag pans the camera; only a still right-click picks.
  if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  const id = worldManager.factoryAt(ndc);
  if (!id) return;
  worldManager.select(id);
  agentPanel.open(id, { x: e.clientX, y: e.clientY });
};
/* Touch has no right-click: a long press on a factory opens its agent panel. */
const LONG_PRESS_MS = 550;
const LONG_PRESS_SLOP = 10;
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let pressAt: { x: number; y: number } | null = null;
const cancelPress = (): void => {
  if (pressTimer !== null) clearTimeout(pressTimer);
  pressTimer = null;
  pressAt = null;
};
const onTouchPointerDown = (e: PointerEvent): void => {
  cancelPress();
  if (e.pointerType !== 'touch' || !e.isPrimary) return;
  const at = { x: e.clientX, y: e.clientY };
  pressAt = at;
  pressTimer = setTimeout(() => {
    pressTimer = null;
    const rect = canvas.getBoundingClientRect();
    const id = worldManager.factoryAt(
      new THREE.Vector2(
        ((at.x - rect.left) / rect.width) * 2 - 1,
        -((at.y - rect.top) / rect.height) * 2 + 1,
      ),
    );
    if (!id) return;
    worldManager.select(id);
    agentPanel.open(id, at);
  }, LONG_PRESS_MS);
};
const onTouchPointerMove = (e: PointerEvent): void => {
  if (pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > LONG_PRESS_SLOP) {
    cancelPress();
  }
};
const onCanvasKeyDown = (e: KeyboardEvent): void => {
  const ids = worldManager.factoryIds;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    if (ids.length === 0) return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const at = worldManager.selectedId ? ids.indexOf(worldManager.selectedId) : -1;
    worldManager.select(ids[(at + step + ids.length) % ids.length] ?? null);
  } else if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault();
    const id = worldManager.selectedId ?? ids[0];
    if (!id) return;
    worldManager.select(id);
    agentPanel.open(id);
  }
};
canvas.addEventListener('pointerdown', onCanvasPointerDown);
canvas.addEventListener('pointerdown', onTouchPointerDown);
canvas.addEventListener('pointermove', onTouchPointerMove);
canvas.addEventListener('pointerup', cancelPress);
canvas.addEventListener('pointercancel', cancelPress);
canvas.addEventListener('contextmenu', onCanvasContextMenu);
canvas.addEventListener('keydown', onCanvasKeyDown);
// `Home` re-centres the camera on HQ with the whole town in view.
const onHomeKey = (e: KeyboardEvent): void => {
  if (e.key !== 'Home') return;
  const target = e.target;
  if (target instanceof HTMLElement && target.closest('input, textarea, select')) return;
  e.preventDefault();
  cameraTouched = false;
  frameTown();
};
window.addEventListener('keydown', onHomeKey);
import.meta.hot?.dispose(() => {
  window.removeEventListener('keydown', onHomeKey);
  cancelPress();
  canvas.removeEventListener('pointerdown', onCanvasPointerDown);
  canvas.removeEventListener('pointerdown', onTouchPointerDown);
  canvas.removeEventListener('pointermove', onTouchPointerMove);
  canvas.removeEventListener('pointerup', cancelPress);
  canvas.removeEventListener('pointercancel', cancelPress);
  canvas.removeEventListener('contextmenu', onCanvasContextMenu);
  canvas.removeEventListener('keydown', onCanvasKeyDown);
  agentPanel.destroy();
  worldManager.removeEventListener('select', onSelect);
  factoryPanel.destroy();
  hqPanel.destroy();
  legendPanel.destroy();
  proposalsPanel.destroy();
  ceoChatPanel.destroy();
  unsubscribeBoard();
  if (boardNudge) clearTimeout(boardNudge);
  boardPanel.destroy();
  clearInterval(reviewTimer);
  reviewPanel.destroy();
  unsubscribeStaff();
  if (staffNudge) clearTimeout(staffNudge);
  staffPanel.destroy();
  limitPrompt.destroy();
  needsYouPrompt.destroy();
});
