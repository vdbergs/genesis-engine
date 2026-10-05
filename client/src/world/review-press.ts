/**
 * A review press: the location where reviewers and critics stand, outside the
 * worker's zone. Shows figures for all reviewing and critic agents.
 */

import * as THREE from 'three';
import type { Agent, Factory } from '@world/types';
import { AgentFigure } from './figures';
import { GE } from './palette';
import { figureSpot } from './visuals';

const pressGeo = new THREE.BoxGeometry(2, 0.04, 1);
const pressMat = new THREE.MeshLambertMaterial({ color: GE.paper });

export class ReviewPressMesh {
  readonly group = new THREE.Group();
  private readonly figures = new Map<string, AgentFigure>();
  private readonly agents = new Map<string, Agent>();
  private readonly platform: THREE.Mesh;

  constructor() {
    this.platform = new THREE.Mesh(pressGeo, pressMat);
    this.platform.castShadow = false;
    this.platform.position.y = 0.02;
    this.group.add(this.platform);
  }

  /** Sync figures with reviewers and critics from all zones. */
  update(factory: Factory): void {
    const reviewersAndCritics: Agent[] = [];
    for (const zone of factory.zones) {
      for (const agent of zone.agents) {
        if (agent.role === 'reviewer' || agent.role === 'critic') {
          reviewersAndCritics.push(agent);
        }
      }
    }

    const ids = new Set(reviewersAndCritics.map((a) => a.id));
    for (const [id, figure] of [...this.figures]) {
      if (ids.has(id)) continue;
      this.group.remove(figure.group);
      this.figures.delete(id);
      this.agents.delete(id);
    }

    let index = 0;
    for (const agent of reviewersAndCritics) {
      let figure = this.figures.get(agent.id);
      if (!figure) {
        figure = new AgentFigure(agent.role);
        this.figures.set(agent.id, figure);
        this.group.add(figure.group);
      }
      this.agents.set(agent.id, agent);
      figure.setSpot(figureSpot(index, agent.activity));
      index++;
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

  /** Geometry and material are shared module-wide, so only the maps are cleared. */
  dispose(): void {
    this.figures.clear();
    this.agents.clear();
  }
}
