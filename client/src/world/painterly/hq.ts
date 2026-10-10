/**
 * Painterly HQ (reference 01): the greybox HQ is already a roofless two-storey cutaway, so this
 * dresses it in place: warm light pooled on both floors, a fixed desk scene, ink outlines, and
 * lighting that follows the clock. Code only, no image assets. The greybox HQ keeps every setter
 * and its `tick`, and no position is written.
 */
import * as THREE from 'three';
import { GreyboxHq } from '../greybox/hq';
import { GE } from '../palette';
import { daylightAt, minutesOf, type Daylight } from './daylight';

const WIDTH = 14;
const DEPTH = 10;
const STOREY = 3;
const SLAB_TOP = 0.1;

const unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

export class PainterlyHq extends GreyboxHq {
  private readonly pools: THREE.MeshBasicMaterial[] = [];
  private readonly sceneMat = new THREE.MeshStandardMaterial({ color: GE.brass, flatShading: true, roughness: 1 });
  private readonly outlineMat = new THREE.LineBasicMaterial({ color: GE.ink });
  private readonly edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(WIDTH, STOREY, DEPTH), 30);
  private light: Daylight = daylightAt(minutesOf(Date.now()));
  private sinceLight = 0;

  constructor() {
    super();
    const dress = new THREE.Group();
    dress.name = 'hq.painterly';
    for (const [name, y] of [
      ['ground', SLAB_TOP],
      ['upper', STOREY + SLAB_TOP],
    ] as const) {
      const mat = new THREE.MeshBasicMaterial({ color: GE.ochre });
      const pool = new THREE.Mesh(unit, mat);
      pool.name = `hq.light.${name}`;
      pool.scale.set(WIDTH - 1, 0.02, DEPTH - 1);
      pool.position.set(0, y, 0);
      this.pools.push(mat);
      const outline = new THREE.LineSegments(this.edges, this.outlineMat);
      outline.name = `hq.outline.${name}`;
      outline.position.set(0, y - SLAB_TOP + STOREY / 2, 0);
      dress.add(pool, outline);
      // A fixed decorative scene: a desk and a monitor on each floor.
      const desk = new THREE.Mesh(unit, this.sceneMat);
      desk.name = `hq.scene.desk-${name}`;
      desk.scale.set(2.2, 0.7, 1);
      desk.position.set(4, y, -3.4);
      const screen = new THREE.Mesh(unit, this.sceneMat);
      screen.name = `hq.scene.screen-${name}`;
      screen.scale.set(0.7, 0.5, 0.1);
      screen.position.set(4, y + 0.7, -3.6);
      dress.add(desk, screen);
    }
    this.object.add(dress);
    this.setMinutes(minutesOf(Date.now()));
  }

  /** Light the rooms for a clock reading, in minutes since midnight. */
  setMinutes(minutes: number): void {
    this.light = daylightAt(minutes);
    const lit = new THREE.Color(GE.ochre).lerp(new THREE.Color(GE.paper), 0.45 - 0.35 * this.light.warmth);
    for (const mat of this.pools) mat.color.copy(lit);
    this.sceneMat.color.setHex(GE.brass).multiplyScalar(0.65 + 0.35 * this.light.sun);
  }

  get daylight(): Daylight {
    return this.light;
  }

  override tick(dtSeconds: number): void {
    super.tick(dtSeconds);
    // The lighting follows the clock: re-read it once a second.
    this.sinceLight += dtSeconds;
    if (this.sinceLight >= 1) {
      this.sinceLight = 0;
      this.setMinutes(minutesOf(Date.now()));
    }
  }

  override dispose(): void {
    this.sceneMat.dispose();
    this.outlineMat.dispose();
    this.edges.dispose();
    for (const mat of this.pools) mat.dispose();
    super.dispose();
  }
}

export const createPainterlyHq = (): PainterlyHq => new PainterlyHq();
