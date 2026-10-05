/**
 * Agent figures: low-poly procedural figures for different roles (worker, reviewer,
 * critic, rescue-senior, rescue-chief, cleaning-crew) with simple animations for
 * idle, working, reviewing, walking, and compacting, driven by the activity field.
 */

import * as THREE from 'three';
import type { AgentActivity, VisibleRole } from '@world/types';
import { GE } from './palette';

function lambert(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Procedural arm/leg swinging for walking and working animations. */
function swingPhase(timeMs: number, frequency: number, phase: number = 0): number {
  return Math.sin((timeMs / 1000) * frequency * Math.PI * 2 + phase);
}

/** Idle stance: arms at sides, legs straight. */
function idleArms(leftArm: THREE.Group, rightArm: THREE.Group): void {
  leftArm.rotation.z = 0;
  rightArm.rotation.z = 0;
}

/** Working stance: arms bent, slight movement. */
function workingArms(leftArm: THREE.Group, rightArm: THREE.Group, timeMs: number): void {
  const swing = swingPhase(timeMs, 1) * 0.15;
  leftArm.rotation.z = -0.3 + swing;
  rightArm.rotation.z = 0.3 - swing;
}

/** Reviewing: arms down, head tilted. */
function reviewingArms(leftArm: THREE.Group, rightArm: THREE.Group): void {
  leftArm.rotation.z = 0;
  rightArm.rotation.z = 0;
}

/** Walking: arms and legs swing naturally. */
function walkingArms(leftArm: THREE.Group, rightArm: THREE.Group, timeMs: number): void {
  const swing = swingPhase(timeMs, 1.5);
  leftArm.rotation.z = swing * 0.4;
  rightArm.rotation.z = -swing * 0.4;
}

/** Compacting (cleaning): larger, more frantic movements. */
function compactingArms(leftArm: THREE.Group, rightArm: THREE.Group, timeMs: number): void {
  const swing = swingPhase(timeMs, 2.5);
  leftArm.rotation.z = swing * 0.6 - 0.2;
  rightArm.rotation.z = -swing * 0.6 + 0.2;
}

/**
 * A single agent figure: low-poly placeholder with a body, head, arms, and legs.
 * Position and orient it before adding to a zone. The figure updates its pose
 * and animation each frame based on its activity.
 */
export class AgentFigure {
  readonly group = new THREE.Group();
  private readonly head: THREE.Mesh;
  private readonly body: THREE.Mesh;
  private readonly leftArm: THREE.Group;
  private readonly rightArm: THREE.Group;
  private readonly leftLeg: THREE.Group;
  private readonly rightLeg: THREE.Group;
  private lastTimeMs = 0;

  constructor(_role: VisibleRole, roleColor: number) {
    // Head
    this.head = new THREE.Mesh(new THREE.SphereGeometry(0.25, 8, 8), lambert(GE.paper));
    this.head.position.y = 1.2;
    this.head.castShadow = true;

    // Body
    this.body = box(0.3, 0.6, 0.2, lambert(roleColor));
    this.body.position.y = 0.6;

    // Arms
    this.leftArm = new THREE.Group();
    const leftArmBone = box(0.1, 0.5, 0.1, lambert(GE.paper));
    leftArmBone.position.y = -0.25;
    this.leftArm.add(leftArmBone);
    this.leftArm.position.set(-0.2, 0.8, 0);

    this.rightArm = new THREE.Group();
    const rightArmBone = box(0.1, 0.5, 0.1, lambert(GE.paper));
    rightArmBone.position.y = -0.25;
    this.rightArm.add(rightArmBone);
    this.rightArm.position.set(0.2, 0.8, 0);

    // Legs
    this.leftLeg = new THREE.Group();
    const leftLegBone = box(0.1, 0.45, 0.1, lambert(GE.slate));
    leftLegBone.position.y = -0.225;
    this.leftLeg.add(leftLegBone);
    this.leftLeg.position.set(-0.1, 0.25, 0);

    this.rightLeg = new THREE.Group();
    const rightLegBone = box(0.1, 0.45, 0.1, lambert(GE.slate));
    rightLegBone.position.y = -0.225;
    this.rightLeg.add(rightLegBone);
    this.rightLeg.position.set(0.1, 0.25, 0);

    this.group.add(this.head, this.body, this.leftArm, this.rightArm, this.leftLeg, this.rightLeg);
  }

  /** Update animation frame based on activity. Call from the render loop. */
  update(timeMs: number, activity: AgentActivity): void {
    if (this.lastTimeMs === 0) this.lastTimeMs = timeMs;

    const legSwing = (activity: AgentActivity, timeMs: number): number => {
      if (activity === 'walking') return swingPhase(timeMs, 1.5) * 0.25;
      if (activity === 'working' || activity === 'compacting') return swingPhase(timeMs, 0.8) * 0.1;
      return 0;
    };

    switch (activity) {
      case 'idle':
        idleArms(this.leftArm, this.rightArm);
        this.leftLeg.rotation.z = 0;
        this.rightLeg.rotation.z = 0;
        break;
      case 'working':
        workingArms(this.leftArm, this.rightArm, timeMs);
        this.leftLeg.rotation.z = legSwing(activity, timeMs);
        this.rightLeg.rotation.z = -legSwing(activity, timeMs);
        break;
      case 'reviewing':
        reviewingArms(this.leftArm, this.rightArm);
        this.leftLeg.rotation.z = 0;
        this.rightLeg.rotation.z = 0;
        break;
      case 'walking':
        walkingArms(this.leftArm, this.rightArm, timeMs);
        const walk = swingPhase(timeMs, 1.5) * 0.3;
        this.leftLeg.rotation.z = walk;
        this.rightLeg.rotation.z = -walk;
        break;
      case 'compacting':
        compactingArms(this.leftArm, this.rightArm, timeMs);
        this.leftLeg.rotation.z = legSwing(activity, timeMs);
        this.rightLeg.rotation.z = -legSwing(activity, timeMs);
        break;
    }

    this.lastTimeMs = timeMs;
  }

  dispose(): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
  }
}

/** Role-to-color mapping for figures. */
export const ROLE_COLORS: Record<VisibleRole, number> = {
  worker: GE.tierBronze,
  reviewer: GE.tierSilver,
  critic: GE.brass,
  'rescue-senior': GE.tierGold,
  'rescue-chief': GE.tierGold,
  'cleaning-crew': GE.slate,
};
