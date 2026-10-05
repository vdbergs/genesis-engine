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
  isVisitor,
  settleLatch,
  shownClutter,
  summariseZone,
  sweepTrigger,
  zoneHandoff,
  type Latch,
  type SweepMode,
  type ZoneSummary,
} from './visits';
import { clutterSlot, figureSpot, MAX_CLUTTER, zoneIssue } from './visuals';

export { clutterCount } from './visuals';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const clutterMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
const tableMat = new THREE.MeshLambertMaterial({ color: GE.ochre });
const padMat = new THREE.MeshLambertMaterial({ color: GE.paperShadow });
const padDimMat = new THREE.MeshLambertMaterial({ color: GE.dim });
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
  private readonly whiteboardMat: THREE.SpriteMaterial;
  private readonly whiteboardTexture: THREE.CanvasTexture;
  private readonly clutter = createClutter();
  private drawnIssue: number | null | undefined;
  private active = true;
  private lastZone: Zone | null = null;
  private summary: ZoneSummary | null = null;
  private trigger: SweepMode | null = null;
  private handoff = false;
  /** Clutter the crew left behind, hidden until the zone really refills. */
  private latch: Latch | null = null;
  /** The crew is sweeping: pieces clear away from `base` as `progress` goes to 1. */
  private sweep: { base: number; progress: number; mode: SweepMode } | null = null;
  private target = 0;
  /** True while a clear sweep is pending or under way, so the board and floor still show the old issue. */
  private holdIssue = false;
  /** Clutter the zone had when the issue ended, for the crew to sweep. */
  private heldClutter = 0;
  /** Set by a factory that can send a crew; without one a cleared zone clears at once. */
  crewOnCall = false;

  constructor(createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')) {
    this.pad = scaledBox(padMat, [3, 0.04, 3], [0, 0.02, 0]);
    this.pad.castShadow = false;
    const table = scaledBox(tableMat, [1.4, 0.5, 0.7], [0, 0.29, -0.45]);

    const canvas = createCanvas();
    canvas.width = 256;
    canvas.height = 256;
    this.whiteboardTexture = new THREE.CanvasTexture(canvas);
    this.whiteboardTexture.colorSpace = THREE.SRGBColorSpace;
    this.whiteboardMat = new THREE.SpriteMaterial({
      map: this.whiteboardTexture,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      transparent: true,
    });
    this.whiteboard = new THREE.Sprite(this.whiteboardMat);
    this.whiteboard.scale.set(1.2, 1.2, 1);
    this.whiteboard.position.set(0, 1.5, -0.9);

    this.group.add(this.pad, table, this.clutter, this.whiteboard);
  }

  /** Sync figures, clutter, whiteboard and dimming with the zone's own agents. */
  update(zone: Zone): void {
    // Reviewers and critics stand at the review press, but still count towards the
    // zone's clutter, whiteboard and dimming below, which read the whole zone.
    const workingAgents = zone.agents.filter((a) => !atPress(a) && !isVisitor(a));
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

    this.lastZone = zone;
    this.handoff = zoneHandoff(zone);
    const summary = summariseZone(zone);
    // A sweep request waits for FactoryMesh to send the crew; a clear holds the display till they finish.
    this.trigger = sweepTrigger(this.summary, summary) ?? this.trigger;
    if (this.crewOnCall && this.trigger === 'clear' && this.drawnIssue !== undefined && !this.holdIssue) {
      this.holdIssue = true;
      this.heldClutter = this.summary?.clutter ?? 0;
    }
    this.summary = summary;
    this.target = summary.clutter;
    this.latch = settleLatch(this.latch, summary.issue, this.target);
    this.refresh();
  }

  /** The sweep the crew should be called for, once; null if none is pending. */
  takeSweep(): { mode: SweepMode; handoff: boolean } | null {
    const mode = this.trigger;
    this.trigger = null;
    return mode ? { mode, handoff: this.handoff } : null;
  }

  /** The crew's sweep: progress 0..1 while they are here, null when none is. */
  setSweep(crew: { progress: number; mode: SweepMode } | null): void {
    if (crew) {
      if (!this.sweep) this.sweep = { base: this.shownTarget, progress: 0, mode: crew.mode };
      this.sweep.progress = crew.progress;
      this.sweep.mode = crew.mode;
    } else if (this.sweep) {
      // Done: what they swept stays gone, and a cleared zone's board wipes and the zone dims.
      if (this.sweep.base > 0 && this.summary) {
        this.latch = { issue: this.summary.issue, count: this.sweep.base };
      }
      this.sweep = null;
      this.holdIssue = false;
    } else {
      return;
    }
    this.refresh();
  }

  private get shownTarget(): number {
    return this.holdIssue ? this.heldClutter : this.target;
  }

  /** Clutter pieces, whiteboard and dimming from the zone's state and the crew's sweep. */
  private refresh(): void {
    const zone = this.lastZone;
    if (!zone) return;
    this.clutter.count = shownClutter(this.shownTarget, this.latch, this.sweep);
    if (this.holdIssue) return;
    const issue = zoneIssue(zone);
    if (issue !== this.drawnIssue) {
      this.drawWhiteboard(issue);
      this.drawnIssue = issue;
    }
    this.setActive(issue !== null);
  }

  /** Number of clutter pieces currently shown. */
  get clutterShown(): number {
    return this.clutter.count;
  }

  /** Issue number on the whiteboard, or null when blank. */
  get issue(): number | null {
    return this.drawnIssue ?? null;
  }

  get isActive(): boolean {
    return this.active;
  }

  get figureCount(): number {
    return this.figures.size;
  }

  figure(agentId: string): AgentFigure | undefined {
    return this.figures.get(agentId);
  }

  private drawWhiteboard(issue: number | null): void {
    const canvas = this.whiteboardTexture.image as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = css(GE.paper);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (issue !== null) {
      ctx.fillStyle = css(GE.ink);
      ctx.font = 'bold 100px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`#${issue}`, canvas.width / 2, canvas.height / 2);
    }
    this.whiteboardTexture.needsUpdate = true;
  }

  /** A zone with no issue gets a dark floor pad and a faded whiteboard. */
  private setActive(active: boolean): void {
    this.active = active;
    this.pad.material = active ? padMat : padDimMat;
    this.whiteboardMat.opacity = active ? 1 : 0.35;
  }

  /** Animate figures each frame. */
  tick(timeMs: number): void {
    for (const [id, figure] of this.figures) {
      const agent = this.agents.get(id);
      if (!agent) continue;
      figure.carryClipboard = this.handoff && agent.activity === 'compacting';
      figure.update(timeMs, agent.activity);
    }
  }

  /** Free what this zone owns; shared geometry and materials stay. */
  dispose(): void {
    this.clutter.dispose();
    this.whiteboardTexture.dispose();
    this.whiteboardMat.dispose();
    this.figures.clear();
    this.agents.clear();
  }
}
