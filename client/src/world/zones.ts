/**
 * A work zone: a workbench and whiteboard for one issue, the agent figures
 * working it, and context clutter that builds up as the agents' context fills.
 * Repeated props (clutter) are instanced; geometries and materials are shared
 * between all zones and never disposed per zone.
 */

import * as THREE from 'three';
import type { Agent, Zone } from '@world/types';
import { AgentFigure } from './figures';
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
  private tidying = false;
  private crew: AgentFigure[] = [];
  private readonly cart = scaledBox(tableMat, [0.5, 0.25, 0.35], [1.1, 0.2, 0.9]);

  constructor(createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')) {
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
        figure = new AgentFigure(agent.role);
        this.figures.set(agent.id, figure);
        this.group.add(figure.group);
      }
      this.agents.set(agent.id, agent);
      const index = agent.activity === 'idle' ? resting++ : busy++;
      figure.setSpot(figureSpot(index, agent.activity));
    }

    // Any agent compacting brings the crew in; the sweep clears the clutter.
    this.setTidying(zone.agents.some((a) => a.activity === 'compacting'));
    this.clutter.count = this.tidying ? 0 : clutterCount(zoneContextFill(zone));

    this.showIssue(zoneIssue(zone));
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

  get isTidying(): boolean {
    return this.tidying;
  }

  /** Number of cleaning crew pawns in the zone (three while tidying, else none). */
  get crewCount(): number {
    return this.crew.length;
  }

  /** The zone's status pill: icon and label, never colour alone; null when nothing special. */
  get statusPill(): { label: string; icon: string; color: string } | null {
    return this.tidying ? { label: 'Tidying up', icon: '\u{1F9F9}', color: '--ge-tidy' } : null;
  }

  /** Crew and sweeper cart arrive when tidying starts and leave when it ends. */
  private setTidying(tidying: boolean): void {
    if (tidying === this.tidying) return;
    this.tidying = tidying;
    if (tidying) {
      this.crew = CREW_SPOTS.map((spot) => {
        const figure = new AgentFigure('cleaning-crew');
        figure.setSpot(spot);
        this.group.add(figure.group);
        return figure;
      });
      this.group.add(this.cart);
    } else {
      for (const figure of this.crew) this.group.remove(figure.group);
      this.crew = [];
      this.group.remove(this.cart);
    }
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
    for (const figure of this.crew) figure.update(timeMs, 'working');
  }

  /** Free what this zone owns; shared geometry and materials stay. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clutter.dispose();
    releaseBoard(this.drawnIssue);
    for (const figure of this.figures.values()) this.group.remove(figure.group);
    this.crew = [];
    this.figures.clear();
    this.agents.clear();
  }
}
