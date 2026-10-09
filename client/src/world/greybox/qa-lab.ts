/**
 * Greybox QA lab: a plain block building on its plot, with a screen. A tester figure stands at the
 * screen while QA runs, that is while a ticket's car has arrived at the lab. Boxes on shared
 * geometry and palette materials, so nothing is freed.
 */
import * as THREE from 'three';
import { tagEntity } from '../entities';
import { PLOT_HALF } from '../town';
import type { Building } from '../trips';
import { buildGreyboxFigure } from './figures';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

const W = PLOT_HALF.width * 2;
const D = PLOT_HALF.depth * 2;

/** The tester works while some ticket stands at the lab (its car has arrived there). */
export function testerWorking(sites: Iterable<Building | null>): boolean {
  for (const site of sites) if (site === 'lab') return true;
  return false;
}

export class QaLabMesh {
  /** Placed by the manager at the plot's centre and yaw. */
  readonly group = new THREE.Group();
  private readonly tester = buildGreyboxFigure('worker').object;

  constructor() {
    tagEntity(this.group, 'qa-lab');
    this.group.name = 'qa-lab';
    // Hidden until the town plan says where it stands.
    this.group.visible = false;
    this.tester.position.set(0, 0, -D / 2 + 2);
    this.tester.visible = false;
    this.group.add(
      piece('qa-lab.floor', geo.box, M.floor, [W, 0.1, D], [0, 0.05, 0]),
      piece('qa-lab.back', geo.box, M.wall, [W, 3, 0.3], [0, 1.5, -D / 2 + 0.15]),
      piece('qa-lab.side-left', geo.box, M.wall, [0.3, 3, D], [-W / 2 + 0.15, 1.5, 0]),
      piece('qa-lab.side-right', geo.box, M.wall, [0.3, 3, D], [W / 2 - 0.15, 1.5, 0]),
      piece('qa-lab.roof', geo.box, M.wallTop, [W + 0.4, 0.3, D + 0.4], [0, 3.15, 0]),
      piece('qa-lab.desk', geo.box, M.furniture, [4, 0.8, 1], [0, 0.5, -D / 2 + 1.2]),
      piece('qa-lab.screen', geo.box, M.furniture, [2.4, 1.4, 0.15], [0, 1.6, -D / 2 + 0.5]),
      this.tester,
    );
  }

  /** Stand the lab at the plan's footprint. */
  place(x: number, z: number, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = yaw;
    this.group.visible = true;
  }

  /** Show the tester while QA runs. */
  setWorking(working: boolean): void {
    this.tester.visible = working;
  }

  get working(): boolean {
    return this.tester.visible;
  }

  dispose(): void {
    this.group.removeFromParent();
  }
}
