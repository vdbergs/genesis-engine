/**
 * Agent figure creation and animation: workers, reviewers, critics, rescue teams.
 * All figures are low-poly procedural shapes with bone-driven animation.
 */

import * as THREE from 'three';
import type { VisibleRole, AgentActivity } from '@world/types';

const INK = 0x3b2a20;
const TEAL = 0x3f7c80;
const SLATE = 0x4e5d6c;
const TERRACOTTA = 0xc4643f;

export interface AgentMesh {
  group: THREE.Group;
  animationState: { activity: AgentActivity; time: number };
  role: VisibleRole;
}

/** Create a simple capsule pawn figure (worker, reviewer, critic). */
function createPawnFigure(role: VisibleRole): THREE.Group {
  const group = new THREE.Group();

  const bodyColor = role === 'worker' ? SLATE : role === 'critic' ? TEAL : 0x8b6f47;
  const bodyGeom = new THREE.CapsuleGeometry(0.4, 1.2, 4, 8);
  const bodyMat = new THREE.MeshLambertMaterial({ color: bodyColor });
  const body = new THREE.Mesh(bodyGeom, bodyMat);
  body.position.y = 0.8;
  body.castShadow = true;
  body.receiveShadow = true;

  const headGeom = new THREE.SphereGeometry(0.35, 8, 8);
  const headMat = new THREE.MeshLambertMaterial({ color: 0xe9b999 });
  const head = new THREE.Mesh(headGeom, headMat);
  head.position.y = 2.1;
  head.castShadow = true;
  head.receiveShadow = true;

  if (role === 'critic' || role === 'reviewer') {
    const peakGeom = new THREE.ConeGeometry(0.4, 0.4, 8);
    const peakMat = new THREE.MeshLambertMaterial({ color: TEAL });
    const peak = new THREE.Mesh(peakGeom, peakMat);
    peak.position.y = 2.5;
    peak.rotation.z = Math.PI / 4;
    peak.castShadow = true;
    peak.receiveShadow = true;
    head.add(peak);
  }

  group.add(body, head);
  return group;
}

/** Create a rescue senior engineer with overalls and tool bag. */
function createRescueSenior(): THREE.Group {
  const group = new THREE.Group();

  const bodyGeom = new THREE.CapsuleGeometry(0.4, 1.2, 4, 8);
  const bodyMat = new THREE.MeshLambertMaterial({ color: SLATE });
  const body = new THREE.Mesh(bodyGeom, bodyMat);
  body.position.y = 0.8;
  body.castShadow = true;
  body.receiveShadow = true;

  const headGeom = new THREE.SphereGeometry(0.35, 8, 8);
  const headMat = new THREE.MeshLambertMaterial({ color: 0xe9b999 });
  const head = new THREE.Mesh(headGeom, headMat);
  head.position.y = 2.1;
  head.castShadow = true;
  head.receiveShadow = true;

  const bagGeom = new THREE.BoxGeometry(0.5, 0.8, 0.3);
  const bagMat = new THREE.MeshLambertMaterial({ color: TERRACOTTA });
  const bag = new THREE.Mesh(bagGeom, bagMat);
  bag.position.set(0.5, 0.6, 0);
  bag.castShadow = true;
  bag.receiveShadow = true;

  group.add(body, head, bag);
  return group;
}

/** Create a chief engineer (Opus rescue) figure. */
function createChiefEngineer(): THREE.Group {
  const group = new THREE.Group();

  const bodyGeom = new THREE.CapsuleGeometry(0.45, 1.3, 4, 8);
  const bodyMat = new THREE.MeshLambertMaterial({ color: INK });
  const body = new THREE.Mesh(bodyGeom, bodyMat);
  body.position.y = 0.85;
  body.castShadow = true;
  body.receiveShadow = true;

  const headGeom = new THREE.SphereGeometry(0.4, 8, 8);
  const headMat = new THREE.MeshLambertMaterial({ color: 0xe9b999 });
  const head = new THREE.Mesh(headGeom, headMat);
  head.position.y = 2.2;
  head.castShadow = true;
  head.receiveShadow = true;

  const hatGeom = new THREE.ConeGeometry(0.45, 0.5, 8);
  const hatMat = new THREE.MeshLambertMaterial({ color: TERRACOTTA });
  const hat = new THREE.Mesh(hatGeom, hatMat);
  hat.position.y = 2.65;
  hat.castShadow = true;
  hat.receiveShadow = true;

  group.add(body, head, hat);
  return group;
}

/** Create a cleaning crew member (overalls, simple). */
function createCrewMember(): THREE.Group {
  const group = new THREE.Group();

  const bodyGeom = new THREE.CapsuleGeometry(0.35, 1.0, 4, 8);
  const bodyMat = new THREE.MeshLambertMaterial({ color: 0x7cb342 });
  const body = new THREE.Mesh(bodyGeom, bodyMat);
  body.position.y = 0.6;
  body.castShadow = true;
  body.receiveShadow = true;

  const headGeom = new THREE.SphereGeometry(0.3, 8, 8);
  const headMat = new THREE.MeshLambertMaterial({ color: 0xe9b999 });
  const head = new THREE.Mesh(headGeom, headMat);
  head.position.y = 1.7;
  head.castShadow = true;
  head.receiveShadow = true;

  group.add(body, head);
  return group;
}

export function createAgent(role: VisibleRole): AgentMesh {
  let figureMesh: THREE.Group;

  switch (role) {
    case 'worker':
    case 'reviewer':
    case 'critic':
      figureMesh = createPawnFigure(role);
      break;
    case 'rescue-senior':
      figureMesh = createRescueSenior();
      break;
    case 'rescue-chief':
      figureMesh = createChiefEngineer();
      break;
    case 'cleaning-crew':
      figureMesh = createCrewMember();
      break;
  }

  return {
    group: figureMesh,
    animationState: { activity: 'idle', time: 0 },
    role,
  };
}

/** Update agent animation based on activity and elapsed time. */
export function updateAgentAnimation(agent: AgentMesh, deltaTime: number): void {
  const { activity } = agent.animationState;
  agent.animationState.time += deltaTime;

  // Simple bob animation for idle and working states
  const body = agent.group.children[0];
  if (body) {
    const baseY = agent.role === 'cleaning-crew' ? 0.6 : agent.role === 'rescue-senior' ? 0.8 : 0.8;

    switch (activity) {
      case 'idle':
        body.position.y = baseY + Math.sin(agent.animationState.time * 1.5) * 0.08;
        agent.group.rotation.z = 0;
        break;

      case 'working':
        body.position.y = baseY + Math.sin(agent.animationState.time * 2.5) * 0.12;
        agent.group.rotation.z = Math.sin(agent.animationState.time * 1.8) * 0.1;
        break;

      case 'reviewing':
        agent.group.rotation.y = Math.sin(agent.animationState.time * 1.2) * 0.3;
        body.position.y = baseY + Math.sin(agent.animationState.time * 1.5) * 0.05;
        break;

      case 'walking':
        agent.group.position.z += Math.sin(agent.animationState.time * 0.005) * 0.01;
        body.position.y = baseY + Math.abs(Math.sin(agent.animationState.time * 2)) * 0.1;
        break;

      case 'compacting':
        body.position.y = baseY + Math.sin(agent.animationState.time * 3) * 0.15;
        agent.group.rotation.z = Math.sin(agent.animationState.time * 2) * 0.15;
        break;
    }
  }
}
