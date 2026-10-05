/**
 * Work zones: areas next to factories where agents work. Each zone has a workbench,
 * whiteboard showing the issue number, figures for agents, and context clutter that
 * builds up as the context fill rises. Zones dim when they have no active issue.
 */

import * as THREE from 'three';
import type { Agent, Zone } from '@world/types';
import { AgentFigure, ROLE_COLORS } from './figures';
import { GE, css } from './palette';

function lambert(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Count of clutter pieces based on context fill (0-1). None below 30%, full near 70%. */
export function clutterCount(contextFill: number): number {
  if (contextFill < 0.3) return 0;
  const fill = Math.min(contextFill, 0.7);
  return Math.floor(5 + (fill - 0.3) * 20);
}

/** Procedural clutter: paper scraps, oil spots, stray parts. */
function createClutter(count: number): THREE.Group {
  const group = new THREE.Group();
  for (let i = 0; i < count; i++) {
    const types = [
      { name: 'paper', size: 0.15, color: GE.paper },
      { name: 'spot', size: 0.08, color: GE.ink },
      { name: 'part', size: 0.1, color: GE.brass },
    ];
    const type = types[i % types.length];
    const clutter = box(type.size, 0.02, type.size, lambert(type.color));
    clutter.position.set(
      (Math.random() - 0.5) * 2,
      0.01 + i * 0.002,
      (Math.random() - 0.5) * 2,
    );
    clutter.rotation.z = Math.random() * Math.PI;
    group.add(clutter);
  }
  return group;
}

/** A work zone: workbench, whiteboard, agent figures, and context clutter. */
export class ZoneMesh {
  readonly group = new THREE.Group();
  private readonly figures = new Map<string, AgentFigure>();
  private readonly agentData = new Map<string, Agent>();
  private readonly whiteboard: THREE.Sprite;
  private readonly whiteboardTexture: THREE.CanvasTexture;
  private clutterGroup: THREE.Group | null = null;
  private currentClutterCount = 0;
  private drawnIssueNumber: number | null = null;

  constructor(createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')) {
    // Workbench: a simple table
    const table = box(1.5, 0.5, 1.5, lambert(GE.ochre));
    table.position.y = 0.25;
    table.castShadow = true;
    this.group.add(table);

    // Whiteboard: canvas texture showing issue number
    const whiteboardCanvas = createCanvas();
    whiteboardCanvas.width = 256;
    whiteboardCanvas.height = 256;
    this.whiteboardTexture = new THREE.CanvasTexture(whiteboardCanvas);
    this.whiteboardTexture.colorSpace = THREE.SRGBColorSpace;
    this.whiteboard = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.whiteboardTexture,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    this.whiteboard.scale.set(1.2, 1.2, 1);
    this.whiteboard.position.set(0, 1.5, -0.8);
    this.group.add(this.whiteboard);
  }

  /** Sync figures and clutter with the zone's agents and context fill. */
  update(zone: Zone, issueNumber: number | null): void {
    // Update figures
    const agentIds = new Set(zone.agents.map((a) => a.id));
    for (const id of [...this.figures.keys()]) {
      if (!agentIds.has(id)) {
        this.figures.get(id)?.dispose();
        this.group.remove(this.figures.get(id)!.group);
        this.figures.delete(id);
        this.agentData.delete(id);
      }
    }

    // Add or update figures
    let figureIndex = 0;
    for (const agent of zone.agents) {
      if (!this.figures.has(agent.id)) {
        const figure = new AgentFigure(agent.role, ROLE_COLORS[agent.role]);
        this.figures.set(agent.id, figure);
        this.group.add(figure.group);
      }
      this.agentData.set(agent.id, agent);
      const figure = this.figures.get(agent.id)!;
      figure.group.position.set((figureIndex - 1) * 0.6, 0.6, 0.2);
      figureIndex++;
    }

    // Update clutter
    const newClutterCount = zone.agents.reduce((max, a) => Math.max(max, clutterCount(a.contextFill)), 0);
    if (newClutterCount !== this.currentClutterCount) {
      if (this.clutterGroup) {
        this.group.remove(this.clutterGroup);
        this.clutterGroup.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose();
            (obj.material as THREE.Material).dispose();
          }
        });
      }
      this.clutterGroup = createClutter(newClutterCount);
      this.group.add(this.clutterGroup);
      this.currentClutterCount = newClutterCount;
    }

    // Update whiteboard issue number
    if (issueNumber !== this.drawnIssueNumber) {
      this.drawWhiteboard(issueNumber);
      this.drawnIssueNumber = issueNumber;
    }

    // Dim the zone if no active issue
    const isActive = issueNumber !== null && zone.agents.some((a) => a.currentIssue === issueNumber);
    this.setActive(isActive);
  }

  private drawWhiteboard(issueNumber: number | null): void {
    const canvas = this.whiteboardTexture.image as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = css(GE.paper);
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (issueNumber !== null) {
      ctx.fillStyle = css(GE.ink);
      ctx.font = 'bold 100px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`#${issueNumber}`, canvas.width / 2, canvas.height / 2);
    }

    this.whiteboardTexture.needsUpdate = true;
  }

  private setActive(active: boolean): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
        const material = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (material instanceof THREE.MeshLambertMaterial) {
          material.emissiveIntensity = active ? 0 : 0.3;
        }
      }
    });
  }

  /** Animate figures each frame. */
  tick(timeMs: number): void {
    for (const [agentId, figure] of this.figures.entries()) {
      const agent = this.agentData.get(agentId);
      if (agent) {
        figure.update(timeMs, agent.activity);
      }
    }
  }

  dispose(): void {
    for (const figure of this.figures.values()) figure.dispose();
    this.figures.clear();
    this.agentData.clear();
    if (this.clutterGroup) {
      this.clutterGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          (obj.material as THREE.Material).dispose();
        }
      });
    }
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
  }
}
