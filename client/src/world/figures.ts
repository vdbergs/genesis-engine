/**
 * Agent figures: low-poly procedural people per role, posed from the snapshot's
 * `activity` field (see `poseFor`). Geometries and materials are shared by every
 * figure, so they are never disposed per figure.
 */

import * as THREE from 'three';
import type { AgentActivity, VisibleRole } from '@world/types';
import { GE } from './palette';
import { poseFor, type Vec2 } from './visuals';
import { buildGreyboxFigure, swingLegs } from './greybox/figures';

export const ROLE_COLORS: Record<VisibleRole, number> = {
  worker: GE.tierBronze,
  reviewer: GE.tierSilver,
  critic: GE.brass,
  'rescue-senior': GE.slate,
  'rescue-chief': GE.terracotta,
  'cleaning-crew': GE.slate,
};

/** `greybox` builds people from plain shapes; `painterly` keeps the low-poly look. */
export type FigureStyle = 'greybox' | 'painterly';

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
  bucket: new THREE.BoxGeometry(0.16, 0.16, 0.16),
  broomHandle: new THREE.BoxGeometry(0.04, 0.8, 0.04),
  broomHead: new THREE.BoxGeometry(0.2, 0.1, 0.1),
  overalls: new THREE.BoxGeometry(0.37, 0.3, 0.25),
  toolBag: new THREE.BoxGeometry(0.2, 0.3, 0.12),
  kartBody: new THREE.BoxGeometry(0.6, 0.3, 1),
  kartTrim: new THREE.BoxGeometry(0.66, 0.06, 1.06),
  kartWheel: new THREE.CylinderGeometry(0.15, 0.15, 0.12, 12),
};

const skin = new THREE.MeshLambertMaterial({ color: GE.paper });
const legs = new THREE.MeshLambertMaterial({ color: GE.slate });
const trim = new THREE.MeshLambertMaterial({ color: GE.ochre });
const rubber = new THREE.MeshLambertMaterial({ color: GE.ink });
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
  readonly group: THREE.Group;
  readonly head: THREE.Group;
  readonly body: THREE.Mesh;
  readonly leftArm: THREE.Group;
  readonly rightArm: THREE.Group;
  readonly leftLeg: THREE.Group;
  readonly rightLeg: THREE.Group;
  /** True while the figure is travelling to its spot. */
  walking = false;
  /** Whether a clipboard is in hand. */
  get holdingClipboard(): boolean {
    return this.clipboard.visible;
  }
  private readonly clipboard: THREE.Object3D;
  private readonly broom: THREE.Object3D;
  /** Resting heights of body and head, which the walking bob offsets. */
  private readonly greybox: boolean;
  private readonly bodyY: number;
  private readonly headY: number;
  private handedClipboard = false;
  private target: Vec2 | null = null;
  private lastTimeMs: number | null = null;

  constructor(
    readonly role: VisibleRole,
    roleColor: number = ROLE_COLORS[role],
    style: FigureStyle = 'painterly',
  ) {
    this.greybox = style === 'greybox';
    if (this.greybox) {
      const parts = buildGreyboxFigure(role);
      this.group = parts.object;
      this.body = parts.body;
      this.head = parts.head;
      this.leftArm = parts.leftArm;
      this.rightArm = parts.rightArm;
      this.leftLeg = parts.leftLeg;
      this.rightLeg = parts.rightLeg;
      this.clipboard = parts.clipboard;
      this.broom = parts.broom;
      this.bodyY = parts.bodyY;
      this.headY = parts.headY;
      return;
    }
    this.group = new THREE.Group();
    this.head = new THREE.Group();
    this.bodyY = 0.73;
    this.headY = 1.27;
    this.clipboard = part(geo.clipboard, trim);
    this.broom = new THREE.Group();
    // The senior's slate overalls need a lighter shirt to read against.
    const shirt = bodyMaterial(this.role === 'rescue-senior' ? GE.paperShadow : roleColor);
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
        const bucket = part(geo.bucket, trim);
        bucket.position.set(0, -0.42, 0.06);
        this.leftArm.add(bucket);
        const handle = part(geo.broomHandle, legs);
        handle.position.y = 0.05;
        const bristles = part(geo.broomHead, trim);
        bristles.position.y = -0.38;
        this.broom.add(handle, bristles);
        this.broom.position.set(0, -0.4, 0.1);
        this.rightArm.add(this.broom);
        break;
      }
      case 'rescue-senior':
      case 'rescue-chief': {
        const sash = part(geo.sash, bodyMaterial(GE.needsYou));
        sash.position.y = 0.88;
        this.group.add(sash);
        if (this.role === 'rescue-senior') {
          const overalls = part(geo.overalls, legs);
          overalls.position.y = 0.58;
          const toolBag = part(geo.toolBag, trim);
          toolBag.position.set(0.2, 0.62, -0.12);
          this.group.add(overalls, toolBag);
        }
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

  /** Hold a clipboard: handed over by the cleaning crew after a forced compact. */
  setHandedClipboard(handed: boolean): void {
    this.handedClipboard = handed;
    this.clipboard.visible = this.role === 'reviewer' || handed;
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

    const pose = poseFor(this.walking ? 'walking' : activity, this.role, timeMs);
    this.leftArm.rotation.x = pose.leftArm;
    this.rightArm.rotation.x = pose.rightArm;
    if (this.greybox) {
      swingLegs(this.leftLeg, this.rightLeg, this.walking, timeMs);
    } else {
      this.leftLeg.rotation.x = pose.leftLeg;
      this.rightLeg.rotation.x = pose.rightLeg;
    }
    this.head.rotation.x = pose.headX;
    this.head.rotation.z = pose.headZ;
    this.clipboard.visible =
      this.role === 'reviewer' ||
      this.handedClipboard ||
      (!this.walking && activity === 'reviewing');
    this.broom.visible = !this.clipboard.visible;
    this.body.position.y = this.bodyY + pose.bob;
    this.head.position.y = this.headY + pose.bob;
  }
}

/** The chief engineer's go-kart: terracotta body, brass trim. Origin at ground level, facing +z. */
export class GoKart {
  readonly group = new THREE.Group();

  constructor(color: number = ROLE_COLORS['rescue-chief']) {
    const body = part(geo.kartBody, bodyMaterial(color));
    body.position.y = 0.3;
    const trimBar = part(geo.kartTrim, bodyMaterial(GE.brass));
    trimBar.position.y = 0.48;
    this.group.add(body, trimBar);
    for (const x of [-0.33, 0.33]) {
      for (const z of [-0.3, 0.3]) {
        const wheel = part(geo.kartWheel, rubber);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(x, 0.15, z);
        this.group.add(wheel);
      }
    }
  }
}
