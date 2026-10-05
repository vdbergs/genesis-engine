/**
 * A review press: the location where reviewers and critics stand, outside the
 * worker's zone. Shows figures for all reviewing and critic agents.
 * The platform, like every figure, uses geometry and materials shared module-wide,
 * so nothing here is disposed per press.
 */

import * as THREE from 'three';
import type { Agent, Factory } from '@world/types';
import { AgentFigure, type FigureStyle } from './figures';
import { GE } from './palette';
import { pressSpot } from './visuals';

const pressGeo = new THREE.BoxGeometry(2, 0.04, 1);
const pressMat = new THREE.MeshLambertMaterial({ color: GE.paper });

/** Reviewers and critics stand at the press rather than in a zone. */
export function atPress(agent: Agent): boolean {
  return agent.role === 'reviewer' || agent.role === 'critic';
}

export class ReviewPressMesh {
  readonly group = new THREE.Group();
  private readonly figures = new Map<string, AgentFigure>();
  private readonly agents = new Map<string, Agent>();
  private readonly platform: THREE.Mesh;

  constructor(private readonly style: FigureStyle = 'painterly') {
    this.platform = new THREE.Mesh(pressGeo, pressMat);
    this.platform.castShadow = false;
    this.platform.position.y = 0.02;
    this.group.add(this.platform);
  }

  /** Sync figures with reviewers and critics from all zones. */
  update(factory: Factory): void {
    const pressAgents = factory.zones.flatMap((zone) => zone.agents.filter(atPress));
    const byId = new Map(pressAgents.map((a) => [a.id, a]));
    for (const [id, figure] of [...this.figures]) {
      // A figure is built for one role; rebuild it if the agent's role changed.
      if (byId.get(id)?.role === figure.role) continue;
      this.removeFigure(id);
    }

    let resting = 0;
    let busy = 0;
    for (const agent of pressAgents) {
      let figure = this.figures.get(agent.id);
      if (!figure) {
        figure = new AgentFigure(agent.role, undefined, this.style);
        this.figures.set(agent.id, figure);
        this.group.add(figure.group);
      }
      this.agents.set(agent.id, agent);
      const index = agent.activity === 'idle' ? resting++ : busy++;
      figure.setSpot(pressSpot(index, agent.activity));
    }
  }

  /** Number of reviewers and critics currently shown. */
  get figureCount(): number {
    return this.figures.size;
  }

  figure(agentId: string): AgentFigure | undefined {
    return this.figures.get(agentId);
  }

  /** Animate figures each frame. */
  tick(timeMs: number): void {
    for (const [id, figure] of this.figures) {
      const agent = this.agents.get(id);
      if (agent) figure.update(timeMs, agent.activity);
    }
  }

  /** Detach every figure; their geometry and materials are shared, so nothing is disposed. */
  dispose(): void {
    for (const id of [...this.figures.keys()]) this.removeFigure(id);
  }

  private removeFigure(id: string): void {
    const figure = this.figures.get(id);
    if (figure) this.group.remove(figure.group);
    this.figures.delete(id);
    this.agents.delete(id);
  }
}
