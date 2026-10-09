/**
 * Greybox flow at HQ's gates: a figure per backlog ticket queuing at Gate A with a number sign
 * for the rest, the figures walking through the gates, and a grey car per ticket waiting in the
 * staff lot. Plain blocks from the existing figure builder, cars and palette; no new art.
 */
import * as THREE from 'three';
import { queueSlots, type HqFlow } from '../hq-flow';
import { buildGreyboxFigure, swingLegs } from './figures';
import { CarsMesh } from './cars';
import { labelSprite } from './town-decor';

const SIGN_HEIGHT = 3;

export class HqFlowMesh {
  readonly group = new THREE.Group();
  private readonly queue: THREE.Group[] = [];
  private readonly walkers = new Map<string, ReturnType<typeof buildGreyboxFigure>>();
  private readonly lotCars = new CarsMesh();
  private sign: THREE.Sprite | null = null;
  private signText = '';

  constructor() {
    this.group.name = 'hq-flow';
    this.lotCars.group.name = 'lot-cars';
    this.group.add(this.lotCars.group);
  }

  update(flow: HqFlow, driving: ReadonlySet<number>, timeMs: number): void {
    const { tickets, overflow } = flow.queue();
    const slots = queueSlots(flow.graph, tickets.length);
    while (this.queue.length > tickets.length) this.queue.pop()?.removeFromParent();
    while (this.queue.length < tickets.length) {
      const figure = buildGreyboxFigure('worker').object;
      this.queue.push(figure);
      this.group.add(figure);
    }
    this.queue.forEach((figure, i) => {
      const at = slots[i]!;
      figure.name = `queue.${tickets[i]}`;
      figure.position.set(at.x, 0, at.z);
      // Face the gate, i.e. towards HQ.
      figure.rotation.y = Math.atan2(-at.x, -at.z);
    });
    this.updateSign(overflow, slots[slots.length - 1]);

    const states = flow.walkerStates();
    const keys = new Set(states.map((s) => s.key));
    for (const [key, parts] of [...this.walkers]) {
      if (keys.has(key)) continue;
      parts.object.removeFromParent();
      this.walkers.delete(key);
    }
    for (const s of states) {
      let parts = this.walkers.get(s.key);
      if (!parts) {
        parts = buildGreyboxFigure('worker');
        this.walkers.set(s.key, parts);
        this.group.add(parts.object);
      }
      parts.object.position.set(s.x, 0, s.z);
      parts.object.rotation.y = s.heading;
      swingLegs(parts.leftLeg, parts.rightLeg, s.walking, timeMs);
    }

    const { cars } = flow.lot(driving);
    this.lotCars.update(cars.map((c) => ({ key: `lot:${c.ticket}`, ticket: c.ticket, x: c.x, z: c.z, heading: 0, halted: false })));
  }

  /** The "+N" sign at the end of the queue when more tickets wait than are drawn. */
  private updateSign(overflow: number, end: { x: number; z: number } | undefined): void {
    const text = overflow > 0 && end ? `+${overflow}` : '';
    if (text !== this.signText) {
      this.sign?.removeFromParent();
      this.sign?.material.map?.dispose();
      this.sign?.material.dispose();
      this.sign = text ? labelSprite(text) : null;
      if (this.sign) this.group.add(this.sign);
      this.signText = text;
    }
    if (this.sign && end) this.sign.position.set(end.x, SIGN_HEIGHT, end.z);
  }

  /** Figures drawn in the queue now, for QA. */
  get queued(): number {
    return this.queue.length;
  }

  dispose(): void {
    this.lotCars.dispose();
    this.sign?.material.map?.dispose();
    this.sign?.material.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}
