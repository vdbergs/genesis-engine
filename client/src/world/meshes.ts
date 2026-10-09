/**
 * Placeholder building meshes: HQ with its fuel gauge, and a factory building
 * with its nameplate. Procedural low-poly geometry in style-guide colours, to
 * be swapped for real assets later. Each object updates in place from world
 * state and disposes everything it created.
 */

import * as THREE from 'three';
import type { AlertLevel, Factory, Usage, WorldEvent } from '@world/types';
import { createPainterlyMaterial } from '../render/painterly-material';
import { tagEntity } from './entities';
import { GE, css } from './palette';
import { lookKey, nameplateLook, needsYouPulse, type NameplateLook } from './nameplate';
import { Baler, CeoFigure } from './hq-props';
import { balerRunning, ceoState, RING_MS, type CeoState } from './hq-state';
import { DockMesh } from './docks';
import { ZoneMesh } from './zones';
import { ReviewPressMesh } from './review-press';
import { REVIEW_PRESS_POS, zoneOffset } from './visuals';
import {
  ANCHORS,
  FOOTPRINT_RADIUS,
  visitPoints as shellVisitPoints,
  zoneSpot,
  type FactoryShell,
} from './greybox/factory';
import { RoadMesh, roadLength, visitRoute } from './roads';
import { VisitTracker, isVisitor, makeRoute, type Route, type VisitState } from './visits';
import { VisitorsMesh } from './visitors';
import type { LineState } from './line-stage';
import type { FigureStyle } from './figures';

/** Makes the canvases nameplates are drawn on; injectable so tests can run without a DOM. */
export type CanvasFactory = () => HTMLCanvasElement;

export const defaultCanvas: CanvasFactory = () => document.createElement('canvas');

/** Top of the HQ plinth in main.ts. */
const PLINTH_TOP = 0.8;

const GAUGE_COLOR: Record<AlertLevel, number> = {
  green: GE.gaugeGreen,
  amber: GE.gaugeAmber,
  red: GE.gaugeRed,
};

/** Needle angle (radians about the dial's axis) for a weekly fraction 0..1: a 270° sweep. */
export function gaugeAngle(fraction: number): number {
  const f = Math.min(Math.max(fraction, 0), 1);
  return (3 * Math.PI) / 4 - f * ((3 * Math.PI) / 2);
}

export function gaugeColor(usage: Usage | null): number {
  return GAUGE_COLOR[usage?.alertLevel ?? 'green'];
}

function lambert(color: number): THREE.MeshToonMaterial {
  return createPainterlyMaterial(color);
}

function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Dispose every geometry, material and texture under `root`. */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    // Sprites share one geometry inside three.js, so only mesh geometry is ours.
    if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of materials) {
        (m as THREE.Material & { map?: THREE.Texture | null }).map?.dispose();
        m.dispose();
      }
    }
  });
}

/** HQ: a chunky two-storey block with a terracotta roof and a brass fuel gauge on its front. */
export class HQMesh {
  readonly group = new THREE.Group();
  private readonly dialFace = lambert(GE.gaugeGreen);
  private readonly needle = new THREE.Group();
  private readonly limitMark = new THREE.Group();
  private needleTarget = gaugeAngle(0);
  private readonly ceo = new CeoFigure();
  private readonly baler = new Baler();
  private usage: Usage | null = null;
  private factories: readonly Factory[] = [];
  private proxyHealthy = true;
  private ringLeft = 0;
  private clock = 0;

  constructor() {
    const body = box(10, 8, 10, lambert(GE.ochre));
    body.position.y = PLINTH_TOP + 4;
    this.group.add(body);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(8, 5, 4), lambert(GE.terracotta));
    roof.rotation.y = Math.PI / 4;
    roof.position.y = PLINTH_TOP + 8 + 2.5;
    roof.castShadow = true;
    this.group.add(roof);

    const door = box(2.2, 3, 0.3, lambert(GE.slate));
    door.position.set(-2.6, PLINTH_TOP + 1.5, 5.05);
    this.group.add(door);

    // The gauge: brass rim, coloured dial face, ink needle and a limit mark.
    const gauge = new THREE.Group();
    gauge.position.set(1.8, PLINTH_TOP + 5, 5);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 0.4, 32), lambert(GE.brass));
    rim.rotation.x = Math.PI / 2;
    const face = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 0.5, 32), this.dialFace);
    face.rotation.x = Math.PI / 2;
    const needleBar = box(0.28, 1.8, 0.12, lambert(GE.ink));
    needleBar.position.y = 0.8;
    this.needle.add(needleBar);
    this.needle.position.z = 0.32;
    const mark = box(0.18, 0.5, 0.12, lambert(GE.paper));
    mark.position.y = 1.7;
    this.limitMark.add(mark);
    this.limitMark.position.z = 0.3;
    gauge.add(rim, face, this.needle, this.limitMark);
    this.group.add(gauge);

    this.needle.rotation.z = this.needleTarget;
    this.limitMark.visible = false;

    // The CEO stands out front beside the door; the baler sits off the east wall.
    this.ceo.group.position.set(-0.4, PLINTH_TOP, 6.6);
    this.baler.group.position.set(6.4, PLINTH_TOP, 1.5);
    this.group.add(this.ceo.group, this.baler.group);
    this.refreshProps();
  }

  /** Follow usage: dial colour and limit mark change now; the needle eases in `tick`. */
  setUsage(usage: Usage | null): void {
    this.usage = usage;
    this.refreshProps();
    this.dialFace.color.setHex(gaugeColor(usage));
    this.needleTarget = gaugeAngle(usage?.weeklyFraction ?? 0);
    this.limitMark.visible = usage !== null;
    this.limitMark.rotation.z = gaugeAngle(usage?.currentLimit ?? 0);
  }

  /** Factories decide whether the CEO is texting. */
  setFactories(factories: readonly Factory[]): void {
    this.factories = factories;
    this.refreshProps();
  }

  /** Headroom proxy health: the baler stops when it is down. */
  setProxyHealthy(healthy: boolean): void {
    this.proxyHealthy = healthy;
    this.refreshProps();
  }

  /** A `usage_alert` came in: the CEO's phone rings for a few seconds. */
  ringPhone(): void {
    this.ringLeft = RING_MS / 1000;
    this.refreshProps();
  }

  /** Ease the needle towards its target; animate the CEO and the baler. */
  tick(dtSeconds: number): void {
    const k = 1 - Math.exp(-dtSeconds * 6);
    this.needle.rotation.z += (this.needleTarget - this.needle.rotation.z) * k;
    this.clock += dtSeconds;
    this.ringLeft = Math.max(0, this.ringLeft - dtSeconds);
    this.refreshProps();
    this.baler.tick(dtSeconds);
  }

  private refreshProps(): void {
    this.ceo.pose(ceoState(this.usage, this.factories, this.ringLeft > 0), this.clock);
    this.baler.setRunning(balerRunning(this.proxyHealthy, this.usage));
  }

  get ceoState(): CeoState {
    return this.ceo.state;
  }

  get balerRunning(): boolean {
    return this.baler.isRunning;
  }

  get needleAngle(): number {
    return this.needle.rotation.z;
  }

  get dialColor(): number {
    return this.dialFace.color.getHex();
  }

  dispose(): void {
    disposeObject(this.group);
  }
}

const PLAQUE_W = 512;
const PLAQUE_H = 128;
/** Nameplate size in world units at PLATE_REF_DISTANCE; the name then reads at about 16 px. */
const PLATE_SCALE = new THREE.Vector2(12, 3);
const PLATE_REF_DISTANCE = 65;

/**
 * Scale factor for a nameplate `distance` from the camera. Growing with distance
 * keeps text near constant on screen; the clamp lets it shrink a little far away
 * and grow a little up close, as the style guide's 12-20 px range asks.
 */
export function plateScale(distance: number): number {
  return Math.min(Math.max(distance / PLATE_REF_DISTANCE, 0.8), 1.5);
}
const NAME_FONT = '"Zilla Slab", Georgia, serif';
const STATE_FONT = '"Nunito Sans", "Segoe UI", sans-serif';

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPlaque(canvas: HTMLCanvasElement, look: NameplateLook): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, PLAQUE_W, PLAQUE_H);
  roundRect(ctx, 6, 6, PLAQUE_W - 12, PLAQUE_H - 12, 22);
  ctx.fillStyle = css(GE.paper);
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = css(look.borderColor);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 50;
  ctx.font = `600 ${size}px ${NAME_FONT}`;
  while (size > 28 && ctx.measureText(look.name).width > PLAQUE_W - 48) {
    size -= 2;
    ctx.font = `600 ${size}px ${NAME_FONT}`;
  }
  ctx.fillStyle = css(look.nameColor);
  ctx.fillText(look.name, PLAQUE_W / 2, 48);

  ctx.font = `700 34px ${STATE_FONT}`;
  ctx.fillStyle = css(look.stateColor);
  ctx.fillText(look.state, PLAQUE_W / 2, 95);
}

function drawHalo(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 30);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

const CLOSED_WALL = new THREE.Color(GE.ochre).lerp(new THREE.Color(GE.ink), 0.45).getHex();
const CLOSED_ROOF = new THREE.Color(GE.terracotta).lerp(new THREE.Color(GE.ink), 0.45).getHex();

const GLOW = new THREE.Color(GE.needsYouGlow);

/** Emissive strength for hover and selection highlights. */
export const HIGHLIGHT = { none: 0, hover: 0.18, selected: 0.32 } as const;

/** The painterly building's own materials and its shutter. */
interface PainterlyBody {
  wall: THREE.MeshToonMaterial;
  roof: THREE.MeshToonMaterial;
  trim: THREE.MeshToonMaterial;
  chimney: THREE.MeshToonMaterial;
  windowMat: THREE.MeshToonMaterial;
  shutter: THREE.Mesh;
}

/** Box with a gable roof, tier trim, chimney, window and roller shutter, added to `group`. */
function buildPainterlyBody(group: THREE.Group): PainterlyBody {
  const body: PainterlyBody = {
    wall: lambert(GE.ochre),
    roof: lambert(GE.terracotta),
    trim: lambert(GE.tierSilver),
    chimney: lambert(GE.slate),
    windowMat: createPainterlyMaterial(GE.ochre),
    shutter: box(3, 2.2, 0.25, lambert(GE.slate)),
  };
  const walls = box(6, 5, 6, body.wall);
  walls.position.y = 2.5;

  // A three-sided cylinder lying along z makes the gable roof.
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.6, 6.4, 3), body.roof);
  roof.rotation.x = -Math.PI / 2;
  roof.position.y = 5 + 1.8;
  roof.castShadow = true;

  const trim = box(6.4, 0.35, 6.6, body.trim);
  trim.position.y = 5.1;

  const chimney = box(1, 2.6, 1, body.chimney);
  chimney.position.set(1.7, 7.6, -1.3);

  const window = box(3.2, 1.4, 0.2, body.windowMat);
  window.position.set(0, 3.5, 3.05);
  window.castShadow = false;

  body.shutter.position.set(0, 1.1, 3.1);
  group.add(walls, roof, trim, chimney, window, body.shutter);
  return body;
}

/**
 * A factory building, plus a camera-facing nameplate. Painterly: box with a gable
 * roof, tier trim, chimney, window and roller shutter; open = lit window, shutter
 * up; closed = dim walls, dark window, shutter down. Greybox: the roofless shell
 * from the `factory` slot, whose rooms hold the zones, dock, press and nameplate.
 */
export class FactoryMesh {
  readonly group = tagEntity(new THREE.Group(), 'factory');
  readonly nameplate: THREE.Sprite;
  readonly halo: THREE.Sprite;
  /** Null when a greybox shell stands in for the painterly building. */
  private readonly body: PainterlyBody | null;
  private readonly shell: FactoryShell | null;
  private highlightLevel: number = HIGHLIGHT.none;
  private readonly selectRing: THREE.Mesh;
  private readonly plaqueCanvas: HTMLCanvasElement;
  private readonly plaqueTexture: THREE.CanvasTexture;
  private readonly haloMat: THREE.SpriteMaterial;
  private readonly zones = new Map<string, ZoneMesh>();
  private readonly dock: DockMesh;
  private readonly reviewPress: ReviewPressMesh;
  private road: RoadMesh | null = null;
  private readonly visitors: VisitorsMesh;
  private readonly visits: VisitTracker;
  private hqDistance = 0;
  private cameraDistance = 100;
  private lastVisitMs: number | null = null;
  private zoneIds: string[] = [];
  private drawnKey = '';
  private pulsing = false;
  private hovered = false;
  private selected = false;
  private open = true;
  private readonly createCanvas: CanvasFactory;

  constructor(
    factory: Factory,
    createCanvas: CanvasFactory = defaultCanvas,
    private readonly style: FigureStyle = 'painterly',
    shell: FactoryShell | null = null,
  ) {
    this.createCanvas = createCanvas;
    this.shell = shell;
    this.visitors = new VisitorsMesh(style);
    this.visits = new VisitTracker((zoneId) => this.routeTo(zoneId));
    this.group.add(this.visitors.group);
    if (shell) this.group.add(shell.group);
    this.body = shell ? null : buildPainterlyBody(this.group);

    // Around the building: the greybox footprint is far wider than the painterly box.
    const ringInner = shell ? FOOTPRINT_RADIUS + 0.4 : 5.2;
    this.selectRing = new THREE.Mesh(
      new THREE.RingGeometry(ringInner, ringInner + 0.8, 48),
      new THREE.MeshBasicMaterial({ color: GE.brass }),
    );
    this.selectRing.rotation.x = -Math.PI / 2;
    this.selectRing.position.y = 0.05;
    this.selectRing.visible = false;

    this.plaqueCanvas = createCanvas();
    this.plaqueCanvas.width = PLAQUE_W;
    this.plaqueCanvas.height = PLAQUE_H;
    this.plaqueTexture = new THREE.CanvasTexture(this.plaqueCanvas);
    this.plaqueTexture.colorSpace = THREE.SRGBColorSpace;
    this.plaqueTexture.anisotropy = 4;
    // Sprites always face the camera, so the plaque is a true billboard.
    this.nameplate = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.plaqueTexture,
        // Writes depth so the ink-outline pass edges the plaque, not the roof behind it.
        depthWrite: true,
        fog: false,
        toneMapped: false,
      }),
    );
    this.nameplate.scale.set(PLATE_SCALE.x, PLATE_SCALE.y, 1);
    this.nameplate.position.y = 12;
    this.nameplate.renderOrder = 2;

    const haloCanvas = createCanvas();
    haloCanvas.width = 128;
    haloCanvas.height = 40;
    drawHalo(haloCanvas);
    const haloTexture = new THREE.CanvasTexture(haloCanvas);
    this.haloMat = new THREE.SpriteMaterial({
      map: haloTexture,
      color: GE.needsYou,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.halo = new THREE.Sprite(this.haloMat);
    this.halo.scale.set(PLATE_SCALE.x + 1.2, PLATE_SCALE.y + 1, 1);
    this.halo.position.y = 12;
    this.halo.renderOrder = 1;
    tagEntity(this.halo, 'marker.needs-you');
    this.halo.visible = false;

    this.group.add(this.selectRing);

    // In greybox each prop attaches to its room by name; painterly lays them round the building.
    this.dock = new DockMesh();
    this.reviewPress = new ReviewPressMesh(style);
    if (shell) {
      this.halo.position.y = ANCHORS.nameplateY;
      this.nameplate.position.y = ANCHORS.nameplateY;
      shell.room('office').add(this.halo, this.nameplate);
      this.dock.group.position.set(ANCHORS.dock.x, 0, ANCHORS.dock.z);
      shell.room('dock').add(this.dock.group);
      this.reviewPress.group.position.set(ANCHORS.print.x, 0, ANCHORS.print.z);
      shell.room('print').add(this.reviewPress.group);
    } else {
      this.group.add(this.halo, this.nameplate);
      this.dock.group.position.set(5, 0, 0);
      this.reviewPress.group.position.set(REVIEW_PRESS_POS.x, 0, REVIEW_PRESS_POS.z);
      this.group.add(this.dock.group, this.reviewPress.group);
    }

    this.setFactory(factory);
  }

  /** Show the ticket and stage this building's line is on (greybox only). */
  setLine(line: LineState | null): void {
    this.shell?.setLine(line);
  }

  /** The board the line sign is drawn on, or null without a greybox shell. */
  get lineSignObject(): THREE.Object3D | null {
    return this.shell?.lineSignObject ?? null;
  }

  /** Whether a raycast hit lands on this building's line sign. */
  isLineSignHit(hit: THREE.Intersection): boolean {
    return this.shell?.isLineSignHit(hit) ?? false;
  }

  /** The world position of the line sign, or null without a greybox shell. */
  lineSignPosition(): THREE.Vector3 | null {
    return this.shell?.lineSignPosition() ?? null;
  }

  /** Lay the road to HQ for a building `distance` away from it. */
  setHqDistance(distance: number): void {
    this.hqDistance = distance;
    const length = roadLength(distance);
    if (this.road) {
      this.road.setLength(length);
    } else {
      this.road = new RoadMesh(length, this.style);
      this.group.add(this.road.group);
    }
  }

  get roadMesh(): RoadMesh | null {
    return this.road;
  }

  /** Follow a factory's state; redraws the plaque only when its text or colours change. */
  setFactory(factory: Factory): void {
    this.setOpen(factory.isOpen);
    this.shell?.setFactory(factory);
    const look = nameplateLook(factory);
    this.body?.trim.color.setHex(look.tierColor);
    this.pulsing = look.pulse;
    this.halo.visible = look.pulse;
    const key = lookKey(look);
    if (key !== this.drawnKey) {
      drawPlaque(this.plaqueCanvas, look);
      this.plaqueTexture.needsUpdate = true;
      this.drawnKey = key;
    }

    // Sync zones: one per factory zone, each showing its own agents' issue.
    const zoneIds = new Set(factory.zones.map((z) => z.id));
    for (const [id, zoneMesh] of [...this.zones]) {
      if (zoneIds.has(id)) continue;
      zoneMesh.group.removeFromParent();
      zoneMesh.dispose();
      this.zones.delete(id);
    }
    factory.zones.forEach((zone, index) => {
      let zoneMesh = this.zones.get(zone.id);
      if (!zoneMesh) {
        zoneMesh = new ZoneMesh(this.createCanvas, this.style);
        this.zones.set(zone.id, zoneMesh);
        (this.shell?.room('assembly') ?? this.group).add(zoneMesh.group);
      }
      // Rescues and the crew walk in from HQ rather than standing in the zone.
      zoneMesh.update({ ...zone, agents: zone.agents.filter((a) => !isVisitor(a)) });
      const at = this.zoneAt(index, factory.zones.length);
      zoneMesh.group.position.set(at.x, 0, at.z);
    });

    this.zoneIds = factory.zones.map((z) => z.id);
    this.visits.sync(factory);

    // Sync dock
    this.dock.update(factory.dockQueue);

    // Sync review press
    this.reviewPress.update(factory);
  }

  /** Route from HQ to a zone's bench, or null if the zone is unknown. */
  private routeTo(zoneId: string): Route | null {
    const index = this.zoneIds.indexOf(zoneId);
    if (index < 0) return null;
    const at = this.zoneAt(index, this.zoneIds.length);
    const spot = { x: 0, z: 0.8 };
    if (this.shell) return makeRoute(shellVisitPoints(this.hqDistance, at, spot));
    return visitRoute(this.hqDistance, at.x, spot);
  }

  /** Zone origin: hall-local in the greybox assembly room, else in the row behind the building. */
  private zoneAt(index: number, count: number): { x: number; z: number } {
    return this.shell ? zoneSpot(index, count) : zoneOffset(index, count);
  }

  /** Where each rescue and crew visitor of this factory stands. */
  get visitStates(): VisitState[] {
    return this.visits.states();
  }

  private setOpen(open: boolean): void {
    this.open = open;
    const body = this.body;
    if (!body) return;
    body.wall.color.setHex(open ? GE.ochre : CLOSED_WALL);
    body.roof.color.setHex(open ? GE.terracotta : CLOSED_ROOF);
    body.windowMat.color.setHex(open ? GE.ochre : GE.slate);
    body.windowMat.emissive.setHex(open ? GE.ochre : 0x000000);
    body.windowMat.emissiveIntensity = open ? 0.6 : 0;
    // Rolled up into a thin band above the door when open, down to the ground when closed.
    body.shutter.scale.y = open ? 0.2 : 1;
    body.shutter.position.y = open ? 2.0 : 1.1;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get isPulsing(): boolean {
    return this.pulsing;
  }

  /** Hover and selection both brighten the building; selection also shows a brass ring. */
  setHighlight(hovered: boolean, selected: boolean): void {
    this.hovered = hovered;
    this.selected = selected;
    const level = selected ? HIGHLIGHT.selected : hovered ? HIGHLIGHT.hover : HIGHLIGHT.none;
    this.highlightLevel = level;
    // The greybox shell keeps its greys; only the ring shows selection there.
    const b = this.body;
    for (const m of b ? [b.wall, b.roof, b.trim, b.chimney] : []) {
      m.emissive.setHex(GE.ochre);
      m.emissiveIntensity = level;
    }
    this.selectRing.visible = selected;
  }

  get highlight(): { hovered: boolean; selected: boolean; level: number } {
    return { hovered: this.hovered, selected: this.selected, level: this.highlightLevel };
  }

  /** A live `compact` or `clear` event goes to the zone working that issue. */
  handleEvent(event: WorldEvent): void {
    if (event.kind !== 'compact' && event.kind !== 'clear') return;
    for (const zone of this.zones.values()) {
      if (zone.issue !== event.issue) continue;
      if (event.kind === 'compact') zone.compact(event.reason);
      else zone.clear();
    }
  }

  /** Zone meshes by zone id. */
  get zoneMeshes(): ReadonlyMap<string, ZoneMesh> {
    return this.zones;
  }

  get dockMesh(): DockMesh {
    return this.dock;
  }

  get reviewPressMesh(): ReviewPressMesh {
    return this.reviewPress;
  }

  /** Animate the Needs-you halo: 1 Hz pulse between needs-you red and its glow colour. */
  tick(timeMs: number): void {
    if (this.pulsing) {
      const p = needsYouPulse(timeMs);
      this.haloMat.color.setHex(GE.needsYou).lerp(GLOW, p);
      this.haloMat.opacity = 0.55 + 0.45 * p;
    }
    // Animate zones
    for (const zone of this.zones.values()) {
      zone.tick(timeMs);
    }
    // Animate review press
    this.reviewPress.tick(timeMs);
    // Advance visitors by elapsed time.
    const dtMs = this.lastVisitMs === null ? 0 : Math.min(timeMs - this.lastVisitMs, 100);
    this.lastVisitMs = timeMs;
    this.visits.step(dtMs);
    this.visitors.update(this.visits.states(), this.cameraDistance, timeMs);
  }

  /** Size the nameplate for its distance from the camera. */
  setPlateDistance(distance: number): void {
    this.cameraDistance = distance;
    const k = plateScale(distance);
    this.nameplate.scale.set(PLATE_SCALE.x * k, PLATE_SCALE.y * k, 1);
    this.halo.scale.set((PLATE_SCALE.x + 1.2) * k, (PLATE_SCALE.y + 1) * k, 1);
  }

  get haloOpacity(): number {
    return this.haloMat.opacity;
  }

  dispose(): void {
    // Zones, dock, and reviewPress own their buffers and share the rest; keep them out of disposeObject.
    for (const zone of this.zones.values()) {
      zone.group.removeFromParent();
      zone.dispose();
    }
    this.zones.clear();
    this.group.remove(this.visitors.group);
    this.visitors.dispose();
    this.dock.group.removeFromParent();
    this.dock.dispose();
    this.reviewPress.group.removeFromParent();
    this.reviewPress.dispose();
    // In greybox the nameplate hangs in a room, which the shell takes away with it.
    for (const sprite of [this.nameplate, this.halo]) {
      sprite.removeFromParent();
      disposeObject(sprite);
    }
    // The road shares its strip geometry and material; it owns only its dashes.
    if (this.road) {
      this.group.remove(this.road.group);
      this.road.dispose();
    }
    this.shell?.dispose();
    disposeObject(this.group);
  }
}
