/**
 * Things that stand beside HQ and show company-wide state: the CEO with the
 * phone and the Headroom baler. Each owns its geometry and materials; dispose
 * them with `disposeObject(prop.group)`.
 */

import * as THREE from 'three';
import { createPainterlyMaterial } from '../render/painterly-material';
import { GE } from './palette';
import type { CeoState } from './hq-state';

function block(
  w: number,
  h: number,
  d: number,
  color: number,
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), createPainterlyMaterial(color));
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** An arm hanging from a shoulder pivot; negative rotation.x swings it forward (+z). */
function arm(x: number, parent: THREE.Object3D): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, 1.0, 0);
  block(0.12, 0.46, 0.12, GE.ink, pivot, 0, -0.23, 0);
  parent.add(pivot);
  return pivot;
}

/** The CEO: a suited figure in `ink` with a phone. Origin at foot level, facing +z. */
export class CeoFigure {
  readonly group = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly leftArm: THREE.Group;
  private readonly rightArm: THREE.Group;
  private readonly phone = new THREE.Group();
  private readonly body: THREE.Mesh;
  private current: CeoState = 'idle';

  constructor() {
    this.body = block(0.4, 0.6, 0.24, GE.ink, this.group, 0, 0.75, 0);
    block(0.14, 0.4, 0.14, GE.slate, this.group, -0.09, 0.2, 0);
    block(0.14, 0.4, 0.14, GE.slate, this.group, 0.09, 0.2, 0);
    // Paper tie down the front of the jacket.
    block(0.06, 0.34, 0.02, GE.paper, this.group, 0, 0.8, 0.13);

    const skull = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 8, 6),
      createPainterlyMaterial(GE.paper),
    );
    skull.castShadow = true;
    this.head.add(skull);
    this.head.position.y = 1.3;
    this.group.add(this.head);

    this.leftArm = arm(-0.26, this.group);
    this.rightArm = arm(0.26, this.group);
    // The phone sits in the right hand, at the end of the arm.
    block(0.1, 0.18, 0.03, GE.teal, this.phone, 0, 0, 0);
    this.phone.position.set(0, -0.5, 0.06);
    this.rightArm.add(this.phone);

    this.group.scale.setScalar(1.6);
    this.pose('idle', 0);
  }

  get state(): CeoState {
    return this.current;
  }

  get phoneVisible(): boolean {
    return this.phone.visible;
  }

  /** Pose for `state` at `timeS` seconds of animation clock. */
  pose(state: CeoState, timeS: number): void {
    this.current = state;
    const left = this.leftArm.rotation;
    const right = this.rightArm.rotation;
    this.phone.visible = state !== 'idle';
    this.phone.rotation.set(0, 0, 0);
    this.head.rotation.set(0, 0, 0);
    left.set(0, 0, 0);
    right.set(0, 0, 0);
    this.body.position.y = 0.75;
    switch (state) {
      case 'idle':
        // Slow breathing.
        this.body.position.y = 0.75 + Math.sin(timeS * 1.5) * 0.01;
        break;
      case 'ringing': {
        // Phone raised and buzzing in the hand.
        right.x = -1.9;
        this.phone.rotation.z = Math.sin(timeS * 40) * 0.25;
        this.body.position.y = 0.75 + Math.abs(Math.sin(timeS * 8)) * 0.03;
        break;
      }
      case 'phone-out':
        // Standing at HQ, phone held out and steady, looking at it.
        right.x = -1.2;
        this.head.rotation.x = 0.3;
        break;
      case 'texting':
        // Both hands forward, head bowed, thumbs tapping.
        right.x = -1.0;
        left.x = -1.0;
        this.head.rotation.x = 0.45;
        this.phone.rotation.x = Math.sin(timeS * 14) * 0.08;
        break;
    }
  }
}

/** Seconds for one press stroke of the baler. */
export const BALER_CYCLE_S = 4;
const MAX_BALES = 4;
const BALE_H = 0.45;
const PLATE_TOP = 2.6;
const PLATE_LOW = 1.5;

/**
 * The Headroom baler: a slate block with a squashing plate. While running the
 * plate presses every cycle and a bale joins the stack; when the stack is full it
 * is carted off and starts again. Stopped, the plate rests raised and nothing moves.
 */
export class Baler {
  readonly group = new THREE.Group();
  private readonly plate: THREE.Mesh;
  private readonly bales: THREE.Mesh[] = [];
  private running = false;
  private phase = 0;
  private count = 0;

  constructor() {
    block(2.4, 0.4, 3, GE.slate, this.group, 0, 0.2, 0);
    // Frame: two uprights and a head beam the plate hangs from.
    block(0.3, 3.2, 0.3, GE.slate, this.group, -1.0, 1.8, -1.2);
    block(0.3, 3.2, 0.3, GE.slate, this.group, 1.0, 1.8, -1.2);
    block(2.3, 0.4, 0.5, GE.inkSoft, this.group, 0, 3.6, -1.2);
    this.plate = block(1.7, 0.25, 1.7, GE.brass, this.group, 0, PLATE_TOP, 0);
    for (let i = 0; i < MAX_BALES; i++) {
      const bale = block(1.3, BALE_H, 1.3, i % 2 ? GE.ochre : GE.terracotta, this.group, 0, 0, 0);
      bale.position.y = 0.4 + BALE_H / 2 + i * BALE_H;
      bale.visible = false;
      this.bales.push(bale);
    }
    this.group.position.y = 0;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get baleCount(): number {
    return this.count;
  }

  get plateY(): number {
    return this.plate.position.y;
  }

  setRunning(running: boolean): void {
    this.running = running;
  }

  tick(dtSeconds: number): void {
    if (this.running) {
      const before = this.phase;
      this.phase = (this.phase + dtSeconds / BALER_CYCLE_S) % 1;
      // A bale is added each time the plate bottoms out (phase passes 0.5).
      if (before < 0.5 && this.phase >= 0.5) {
        this.count = this.count >= MAX_BALES ? 1 : this.count + 1;
        this.bales.forEach((b, i) => (b.visible = i < this.count));
      }
    }
    // Plate: down on the stack in the first half of the cycle, back up in the second.
    // Stopped, it eases back to rest at the top.
    const stack = 0.4 + this.count * BALE_H;
    const low = Math.max(PLATE_LOW, stack + 0.15);
    const down = this.running ? Math.sin(Math.PI * this.phase) ** 2 : 0;
    const target = PLATE_TOP + (low - PLATE_TOP) * down;
    const k = this.running ? 1 : 1 - Math.exp(-dtSeconds * 4);
    this.plate.position.y += (target - this.plate.position.y) * k;
  }
}
