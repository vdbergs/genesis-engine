/**
 * Agent figures: low-poly procedural people per role, posed from the snapshot's
 * `activity` field (see `poseFor`). Geometries and materials are shared by every
 * figure, so they are never disposed per figure.
 */

import * as THREE from 'three';
import type { AgentActivity, VisibleRole } from '@world/types';
import { GE } from './palette';
import { poseFor, type Vec2 } from './visuals';

export const ROLE_COLORS: Record<VisibleRole, number> = {
  worker: GE.tierBronze,
  reviewer: GE.tierSilver,
  critic: GE.brass,
  'rescue-senior': GE.slate,
  'rescue-chief': GE.tierGold,
  'cleaning-crew': GE.tidy,
};

/** Walking speed in world units per second. */
const WALK_SPEED = 1.6;

const geo = {
  head: new THREE.SphereGeometry(0.17, 8, 6),
  body: new THREE.BoxGeometry(0.34, 0.56, 0.22),
  limb: new THREE.BoxGeometry(0.1, 0.44, 0.1),
  hat: new THREE.BoxGeometry(0.38, 0.1, 0.38),
  clipboard: new THREE.BoxGeometry(0.22, 0.3, 0.03),
  visor: new THREE.BoxGeometry(0.4, 0.06, 0.2),
  sash: new THREE.BoxGeometry(0.38, 0.1, 0.26),
  bag: new THREE.BoxGeometry(0.2, 0.18, 0.12),
  shaft: new THREE.CylinderGeometry(0.02, 0.02, 0.9, 5),
  bristles: new THREE.ConeGeometry(0.1, 0.18, 6),
};

const skin = new THREE.MeshLambertMaterial({ color: GE.paper });
const legs = new THREE.MeshLambertMaterial({ color: GE.slate });
const trim = new THREE.MeshLambertMaterial({ color: GE.ochre });
const woodMat = new THREE.MeshLambertMaterial({ color: GE.brass });
const bodyMats = new Map<number, THREE.MeshLambertMaterial>();

function bodyMaterial(color: number): THREE.MeshLambertMaterial {
  let m = bodyMats.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color });
    bodyMats.set(color, m);
  }
  return m;
}

function part(g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = true;
  return mesh;
}

/** A limb hanging from a pivot at its top, so rotation.x swings it forward and back. */
function limb(m: THREE.Material, x: number, y: number): THREE.Group {
  const pivot = new THREE.Group();
  const bone = part(geo.limb, m);
  bone.position.y = -0.22;
  pivot.add(bone);
  pivot.position.set(x, y, 0);
  return pivot;
}

/** A low-poly person. The group origin is at foot level, facing +z. */
export class AgentFigure {
  readonly group = new THREE.Group();
  readonly head = new THREE.Group();
  readonly body: THREE.Mesh;
  readonly leftArm: THREE.Group;
  readonly rightArm: THREE.Group;
  readonly leftLeg: THREE.Group;
  readonly rightLeg: THREE.Group;
  /** True while the figure is travelling to its spot. */
  walking = false;
  /** Forces the clipboard into hand, for the handoff when a local model is compacted. */
  carryClipboard = false;
  /** Whether a clipboard is in hand. */
  get holdingClipboard(): boolean {
    return this.clipboard.visible;
  }
  private readonly clipboard = part(geo.clipboard, trim);
  private target: Vec2 | null = null;
  private lastTimeMs: number | null = null;

  constructor(
    readonly role: VisibleRole,
    roleColor: number = ROLE_COLORS[role],
  ) {
    const shirt = bodyMaterial(roleColor);
    this.body = part(geo.body, shirt);
    this.body.position.y = 0.73;

    this.leftArm = limb(skin, -0.24, 1.0);
    this.rightArm = limb(skin, 0.24, 1.0);
    this.leftLeg = limb(legs, -0.09, 0.45);
    this.rightLeg = limb(legs, 0.09, 0.45);

    const skull = part(geo.head, skin);
    this.head.add(skull);
    this.head.position.y = 1.27;

    // Role accessories, so roles read apart beyond shirt colour.
    switch (this.role) {
      case 'worker': {
        const hat = part(geo.hat, trim);
        hat.position.y = 0.16;
        this.head.add(hat);
        break;
      }
      case 'critic': {
        const visor = part(geo.visor, legs);
        visor.position.set(0, 0.08, 0.14);
        this.head.add(visor);
        break;
      }
      case 'cleaning-crew': {
        // A broom in the right hand: shaft slanting forward, bristles at the floor end.
        const broom = new THREE.Group();
        broom.add(part(geo.shaft, woodMat));
        const bristles = part(geo.bristles, trim);
        bristles.position.y = -0.5;
        bristles.rotation.x = Math.PI;
        broom.add(bristles);
        broom.position.set(0, -0.3, 0.12);
        broom.rotation.x = 0.5;
        this.rightArm.add(broom);
        break;
      }
      case 'rescue-senior':
      case 'rescue-chief': {
        if (this.role === 'rescue-senior') {
          // Tool bag on the hip.
          const bag = part(geo.bag, woodMat);
          bag.position.set(0.26, 0.5, 0);
          this.group.add(bag);
        }
        const sash = part(geo.sash, bodyMaterial(GE.needsYou));
        sash.position.y = 0.88;
        this.group.add(sash);
        break;
      }
    }
    // Reviewers always carry a clipboard; anyone else picks one up to review.
    this.clipboard.position.set(0, -0.28, 0.08);
    this.rightArm.add(this.clipboard);
    this.clipboard.visible = this.role === 'reviewer';
    if (this.role === 'rescue-chief') this.group.scale.setScalar(1.15);

    this.group.add(this.body, this.head, this.leftArm, this.rightArm, this.leftLeg, this.rightLeg);
  }

  /** Walk to `spot` (zone-local) on following updates; the first call just places the figure. */
  setSpot(spot: Vec2): void {
    if (this.lastTimeMs === null && !this.target) {
      this.group.position.set(spot.x, 0, spot.z);
    }
    this.target = spot;
  }

  /** Move toward the spot and pose for `activity` at `timeMs`. Call each frame. */
  update(timeMs: number, activity: AgentActivity): void {
    const dt = this.lastTimeMs === null ? 0 : Math.min((timeMs - this.lastTimeMs) / 1000, 0.1);
    this.lastTimeMs = timeMs;

    this.walking = false;
    if (this.target) {
      const dx = this.target.x - this.group.position.x;
      const dz = this.target.z - this.group.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.02) {
        const step = Math.min(dist, WALK_SPEED * dt);
        this.group.position.x += (dx / dist) * step;
        this.group.position.z += (dz / dist) * step;
        this.group.rotation.y = Math.atan2(dx, dz);
        this.walking = true;
      } else if (activity !== 'walking') {
        // At the bench: face it (-z).
        this.group.rotation.y = Math.PI;
      }
    }

    this.applyPose(timeMs, activity);
  }

  /** Put the figure at (x, z) facing `heading`, for callers that move it themselves (route followers). */
  place(x: number, z: number, heading: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = heading;
    this.target = null;
  }

  /** Pose for `activity` at `timeMs`; `walking` swings the legs whatever the activity. */
  animate(timeMs: number, activity: AgentActivity, walking: boolean): void {
    this.walking = walking;
    this.lastTimeMs = timeMs;
    this.applyPose(timeMs, activity);
  }

  private applyPose(timeMs: number, activity: AgentActivity): void {
    const pose = poseFor(this.walking ? 'walking' : activity, this.role, timeMs);
    this.leftArm.rotation.x = pose.leftArm;
    this.rightArm.rotation.x = pose.rightArm;
    this.leftLeg.rotation.x = pose.leftLeg;
    this.rightLeg.rotation.x = pose.rightLeg;
    this.head.rotation.x = pose.headX;
    this.head.rotation.z = pose.headZ;
    this.clipboard.visible =
      this.role === 'reviewer' || this.carryClipboard || (!this.walking && activity === 'reviewing');
    this.body.position.y = 0.73 + pose.bob;
    this.head.position.y = 1.27 + pose.bob;
  }
}
