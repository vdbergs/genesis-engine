/**
 * A work zone: a workbench and whiteboard for one issue, the agent figures
 * working it, and context clutter that builds up as the agents' context fills.
 * Repeated props (clutter) are instanced; geometries and materials are shared
 * between all zones and never disposed per zone.
 */

import * as THREE from 'three';
import type { Agent, Zone } from '@world/types';
import { tagEntity } from './entities';
import { AgentFigure, type FigureStyle } from './figures';
import { GE, css } from './palette';
import { atPress } from './review-press';
import {
  clutterCount,
  clutterSlot,
  figureSpot,
  MAX_CLUTTER,
  zoneContextFill,
  zoneIssue,
} from './visuals';

export { clutterCount } from './visuals';

const BOARD_PX = 128;

interface Board {
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
  refs: number;
}

// Whiteboards are shared between zones: one texture and material per issue number
// (null is the blank board), freed when the last zone showing it lets go. Canvases
// are bounded by distinct issues in play, not by zone count. The cache is module-level
// and keyed by issue only, so the first zone's `createCanvas` wins for a given board;
// a zone that is never disposed keeps its board alive, so dispose the zones you create.
const boards = new Map<number | null, Board>();

function acquireBoard(issue: number | null, createCanvas: () => HTMLCanvasElement): Board {
  let board = boards.get(issue);
  if (!board) {
    const canvas = createCanvas();
    canvas.width = BOARD_PX;
    canvas.height = BOARD_PX;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = css(GE.paper);
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (issue !== null) {
        ctx.fillStyle = css(GE.ink);
        ctx.font = 'bold 50px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`#${issue}`, canvas.width / 2, canvas.height / 2);
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({
      map: texture,
      // A zone with no issue gets a dark board: a colour change, visible on any backdrop.
      color: issue === null ? GE.dim : 0xffffff,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      transparent: true,
    });
    board = { material, texture, refs: 0 };
    boards.set(issue, board);
  }
  board.refs++;
  return board;
}

function releaseBoard(issue: number | null): void {
  const board = boards.get(issue);
  if (!board || --board.refs > 0) return;
  board.texture.dispose();
  board.material.dispose();
  boards.delete(issue);
}

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const clutterMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
const tableMat = new THREE.MeshLambertMaterial({ color: GE.ochre });
const padMat = new THREE.MeshLambertMaterial({ color: GE.paperShadow });
const padDimMat = new THREE.MeshLambertMaterial({ color: GE.dim });
const CREW_SPOTS = [
  { x: -0.9, z: 0.6 },
  { x: 0, z: 0.9 },
  { x: 0.7, z: 0.5 },
];
/** Where the crew and cart come from and go back to: off the pad's edge. */
const CREW_OFFSTAGE = { x: -4, z: 0.8 };
const CART_SPOT = { x: 1.1, z: 0.9 };
const CART_OFFSTAGE = { x: 4, z: 0.9 };
/** Cart speed, world units per second (the crew's own speed is in figures). */
const CART_SPEED = 1.6;
/** How long an event-driven sweep lasts once the crew has arrived. */
const SWEEP_MS = 2500;
const PILL_PX = { w: 256, h: 64 };
const PILL_LABEL = 'Tidying up';
const PILL_ICON = '\u{1F9F9}';

interface CrewMember {
  figure: AgentFigure;
  spot: { x: number; z: number };
  leaving: boolean;
}
const CLUTTER_COLORS = { paper: GE.paper, part: GE.brass, spot: GE.ink } as const;

/** Scale a shared unit box into a bench-sized mesh. */
function scaledBox(
  material: THREE.Material,
  size: [number, number, number],
  pos: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(unitBox, material);
  mesh.scale.set(...size);
  mesh.position.set(...pos);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** All clutter pieces for a zone in one draw call, each at a fixed spot; only `count` changes. */
function createClutter(): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(unitBox, clutterMat, MAX_CLUTTER);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();
  for (let i = 0; i < MAX_CLUTTER; i++) {
    const slot = clutterSlot(i);
    q.setFromAxisAngle(up, slot.angle);
    m.compose(
      new THREE.Vector3(slot.x, 0.06 + (i % 3) * 0.004, slot.z),
      q,
      new THREE.Vector3(slot.size, 0.03, slot.size),
    );
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, color.setHex(CLUTTER_COLORS[slot.kind]));
  }
  mesh.count = 0;
  mesh.frustumCulled = false;
  return mesh;
}

export class ZoneMesh {
  readonly group = new THREE.Group();
  private readonly figures = new Map<string, AgentFigure>();
  private readonly agents = new Map<string, Agent>();
  private readonly pad: THREE.Mesh;
  private readonly whiteboard: THREE.Sprite;
  private readonly createCanvas: () => HTMLCanvasElement;
  private readonly clutter = createClutter();
  private drawnIssue: number | null = null;
  private active = false;
  private disposed = false;
  private compacting = false;
  private sweepLeftMs = 0;
  private forced = false;
  private crewIn = false;
  private handedOff = false;
  private crew: CrewMember[] = [];
  private cartTarget = CART_OFFSTAGE;
  private lastFill = 0;
  private sweptFill = 0;
  private clearedIssue: number | null = null;
  private lastTickMs: number | null = null;
  private pill: { sprite: THREE.Sprite; texture: THREE.CanvasTexture } | null = null;
  // The cart shares the unit box and material, so it owns nothing to dispose.
  private readonly cart = scaledBox(tableMat, [0.5, 0.25, 0.35], [
    CART_OFFSTAGE.x,
    0.2,
    CART_OFFSTAGE.z,
  ]);

  constructor(
    createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
    private readonly style: FigureStyle = 'painterly',
  ) {
    this.pad = scaledBox(padDimMat, [3, 0.04, 3], [0, 0.02, 0]);
    this.pad.castShadow = false;
    const table = scaledBox(tableMat, [1.4, 0.5, 0.7], [0, 0.29, -0.45]);

    this.createCanvas = createCanvas;
    this.whiteboard = new THREE.Sprite(acquireBoard(null, createCanvas).material);
    this.whiteboard.scale.set(1.2, 1.2, 1);
    this.whiteboard.position.set(0, 1.5, -0.9);

    this.group.add(this.pad, table, this.clutter, this.whiteboard);
  }

  /** Sync figures, clutter, whiteboard and dimming with the zone's own agents. */
  update(zone: Zone): void {
    if (this.disposed) return;
    // Reviewers and critics stand at the review press, but still count towards the
    // zone's clutter, whiteboard and dimming below, which read the whole zone.
    const workingAgents = zone.agents.filter((a) => !atPress(a));
    const ids = new Set(workingAgents.map((a) => a.id));
    for (const [id, figure] of [...this.figures]) {
      if (ids.has(id)) continue;
      this.group.remove(figure.group);
      this.figures.delete(id);
      this.agents.delete(id);
    }

    let resting = 0;
    let busy = 0;
    for (const agent of workingAgents) {
      let figure = this.figures.get(agent.id);
      if (!figure) {
        figure = new AgentFigure(agent.role, undefined, this.style);
        tagEntity(figure.group, 'agent');
        this.figures.set(agent.id, figure);
        this.group.add(figure.group);
      }
      this.agents.set(agent.id, agent);
      const index = agent.activity === 'idle' ? resting++ : busy++;
      figure.setSpot(figureSpot(index, agent.activity));
    }

    // Any agent compacting brings the crew in; the sweep clears the clutter.
    this.compacting = zone.agents.some((a) => a.activity === 'compacting');
    this.lastFill = zoneContextFill(zone);
    // A fill that drops below the swept level (a real compaction) lowers the baseline.
    this.sweptFill = Math.min(this.sweptFill, this.lastFill);
    this.refresh();

    // An issue the `clear` event already ended stays dark until the snapshot catches up.
    let issue = zoneIssue(zone);
    if (issue !== null && issue === this.clearedIssue) issue = null;
    else if (issue !== this.clearedIssue) this.clearedIssue = null;
    this.showIssue(issue);
  }

  /** A `compact` event: the crew comes in and sweeps; `reason` mentioning "forced" also hands over the clipboard. */
  compact(reason = ''): void {
    if (this.disposed) return;
    this.sweepLeftMs = SWEEP_MS;
    this.forced = /forced/i.test(reason);
    this.handedOff = false;
    this.refresh();
  }

  /** A `clear` event, the issue's end: full sweep, whiteboard wiped, zone dim. */
  clear(): void {
    if (this.disposed) return;
    this.clearedIssue = this.drawnIssue;
    this.sweepLeftMs = SWEEP_MS;
    this.forced = false;
    this.refresh();
    this.showIssue(null);
  }

  /** Number of clutter pieces currently shown. */
  get clutterShown(): number {
    return this.clutter.count;
  }

  /** Issue number on the whiteboard, or null when blank. */
  get issue(): number | null {
    return this.drawnIssue;
  }

  get isActive(): boolean {
    return this.active;
  }

  /** True while an agent is compacting or a compact/clear sweep is running. */
  get isTidying(): boolean {
    return this.compacting || this.sweepLeftMs > 0;
  }

  /** Cleaning crew pawns in the zone, including ones still walking in or out. */
  get crewCount(): number {
    return this.crew.length;
  }

  /** Whether the crew is in the zone and every pawn has reached its spot. */
  get crewArrived(): boolean {
    return this.crew.length > 0 && this.crew.every((m) => !m.leaving && this.atSpot(m));
  }

  get cartInZone(): boolean {
    return this.cart.parent === this.group;
  }

  /** Whether a forced compact's clipboard has been handed to the worker. */
  get clipboardHandedOff(): boolean {
    return this.handedOff;
  }

  /** The zone's status pill: icon and label, never colour alone; null when nothing special. */
  get statusPill(): { label: string; icon: string; color: string } | null {
    return this.isTidying ? { label: PILL_LABEL, icon: PILL_ICON, color: '--ge-tidy' } : null;
  }

  private atSpot(m: CrewMember): boolean {
    const p = m.figure.group.position;
    return Math.hypot(p.x - m.spot.x, p.z - m.spot.z) < 0.05;
  }

  /** Bring the crew and cart in or send them off as tidying starts and ends; sets clutter and pill. */
  private refresh(): void {
    const tidying = this.isTidying;
    if (tidying !== this.crewIn) {
      this.crewIn = tidying;
      if (tidying) this.callCrew();
      else this.dismissCrew();
    }
    // A sweep is lasting: clutter only builds up again from the fill left after it.
    if (tidying) this.sweptFill = this.lastFill;
    // The room left after the swept level stands in for the whole 0-1 range.
    const room = 1 - this.sweptFill;
    const fill = room > 0 ? Math.max(0, this.lastFill - this.sweptFill) / room : 0;
    this.clutter.count = tidying ? 0 : clutterCount(fill);
    this.showPill(tidying);
  }

  private callCrew(): void {
    this.dropCrew();
    this.crew = CREW_SPOTS.map((spot) => {
      const figure = new AgentFigure('cleaning-crew', undefined, this.style);
      // The first call places the figure; the second sends it walking in.
      figure.setSpot(CREW_OFFSTAGE);
      figure.setSpot(spot);
      this.group.add(figure.group);
      return { figure, spot, leaving: false };
    });
    this.cart.position.set(CART_OFFSTAGE.x, 0.2, CART_OFFSTAGE.z);
    this.cartTarget = CART_SPOT;
    this.group.add(this.cart);
  }

  private dismissCrew(): void {
    for (const m of this.crew) {
      m.leaving = true;
      m.spot = CREW_OFFSTAGE;
      m.figure.setHandedClipboard(false);
      m.figure.setSpot(CREW_OFFSTAGE);
    }
    this.cartTarget = CART_OFFSTAGE;
    for (const figure of this.figures.values()) figure.setHandedClipboard(false);
    this.forced = false;
  }

  /** Remove every crew pawn and the cart at once. */
  private dropCrew(): void {
    for (const m of this.crew) this.group.remove(m.figure.group);
    this.crew = [];
    this.group.remove(this.cart);
  }

  private showPill(on: boolean): void {
    if (!this.pill) {
      if (!on) return;
      const canvas = this.createCanvas();
      canvas.width = PILL_PX.w;
      canvas.height = PILL_PX.h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = css(GE.tidy);
        ctx.fillRect(0, 0, PILL_PX.w, PILL_PX.h);
        ctx.fillStyle = css(GE.ink);
        ctx.font = 'bold 30px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${PILL_ICON} ${PILL_LABEL}`, PILL_PX.w / 2, PILL_PX.h / 2);
      }
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.SpriteMaterial({
        map: texture,
        depthWrite: false,
        fog: false,
        toneMapped: false,
        transparent: true,
      });
      const sprite = new THREE.Sprite(material);
      sprite.scale.set(1.6, 0.4, 1);
      sprite.position.set(0, 2.4, -0.9);
      this.group.add(sprite);
      this.pill = { sprite, texture };
    }
    this.pill.sprite.visible = on;
  }

  get figureCount(): number {
    return this.figures.size;
  }

  figure(agentId: string): AgentFigure | undefined {
    return this.figures.get(agentId);
  }

  /** Show the issue's shared board; a zone with no issue gets a dark pad and a dark blank board. */
  private showIssue(issue: number | null): void {
    if (this.disposed) return;
    if (issue !== this.drawnIssue) {
      // Acquire before release so a board shared with this zone is never freed in between.
      const next = acquireBoard(issue, this.createCanvas);
      releaseBoard(this.drawnIssue);
      this.whiteboard.material = next.material;
      this.drawnIssue = issue;
    }
    this.active = issue !== null;
    this.pad.material = this.active ? padMat : padDimMat;
  }

  /** The whiteboard's current material, for inspection. */
  get whiteboardMaterial(): THREE.SpriteMaterial {
    return this.whiteboard.material;
  }

  get padMaterial(): THREE.Material {
    return this.pad.material as THREE.Material;
  }

  /** Animate figures each frame. */
  tick(timeMs: number): void {
    for (const [id, figure] of this.figures) {
      const agent = this.agents.get(id);
      if (agent) figure.update(timeMs, agent.activity);
    }
    const dt = this.lastTickMs === null ? 0 : Math.min((timeMs - this.lastTickMs) / 1000, 0.1);
    this.lastTickMs = timeMs;

    this.passClipboard();
    for (const m of [...this.crew]) {
      m.figure.update(timeMs, 'working');
      if (m.leaving && this.atSpot(m)) {
        this.group.remove(m.figure.group);
        this.crew.splice(this.crew.indexOf(m), 1);
      }
    }

    const dx = this.cartTarget.x - this.cart.position.x;
    const dz = this.cartTarget.z - this.cart.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.02) {
      const step = Math.min(dist, CART_SPEED * dt);
      this.cart.position.x += (dx / dist) * step;
      this.cart.position.z += (dz / dist) * step;
    } else if (!this.crewIn) {
      this.group.remove(this.cart);
    }

    // An event-driven sweep runs once the crew is in place.
    if (this.sweepLeftMs > 0 && this.crewIn && this.crewArrived && !this.clipboardPending()) {
      this.sweepLeftMs -= dt * 1000;
      if (this.sweepLeftMs <= 0) {
        this.sweepLeftMs = 0;
        this.refresh();
      }
    }
  }

  private clipboardPending(): boolean {
    return this.forced && !this.handedOff && this.workerFigure() !== undefined;
  }

  private workerFigure(): AgentFigure | undefined {
    for (const [id, figure] of this.figures) {
      if (this.agents.get(id)?.role === 'worker') return figure;
    }
    return undefined;
  }

  /** After a local model's forced compact, a crew pawn carries a clipboard over to the worker. */
  private passClipboard(): void {
    if (!this.forced || this.handedOff || !this.crewIn) return;
    const worker = this.workerFigure();
    const carrier = this.crew.find((m) => !m.leaving);
    if (!worker || !carrier) return;
    const at = worker.group.position;
    carrier.spot = { x: at.x + 0.5, z: at.z + 0.4 };
    carrier.figure.setHandedClipboard(true);
    carrier.figure.setSpot(carrier.spot);
    if (!this.atSpot(carrier)) return;
    carrier.figure.setHandedClipboard(false);
    worker.setHandedClipboard(true);
    carrier.spot = CREW_SPOTS[0]!;
    carrier.figure.setSpot(carrier.spot);
    this.handedOff = true;
  }

  /** Free what this zone owns; shared geometry and materials stay. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clutter.dispose();
    releaseBoard(this.drawnIssue);
    for (const figure of this.figures.values()) this.group.remove(figure.group);
    this.dropCrew();
    if (this.pill) {
      this.group.remove(this.pill.sprite);
      this.pill.texture.dispose();
      this.pill.sprite.material.dispose();
      this.pill = null;
    }
    this.figures.clear();
    this.agents.clear();
  }
}
