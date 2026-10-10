/**
 * Painterly factory (reference 01): the greybox cutaway's footprint, rooms and anchors dressed
 * from code, with no image assets. Warm-lit rooms, a fixed decorative work scene in each, pines
 * round the plot, an ink outline pass, and a nameplate status pill. The shell interface is the
 * greybox one, so cars, walkers, markers, the lunch break and flights keep using the same anchors.
 *
 * The scene is decoration only: it never reads live board data. Layout positions are read from the
 * greybox shell and never written.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Factory } from '@world/types';
import {
  createFactoryShell,
  FLOOR_THICKNESS,
  ROOM_NAMES,
  ROOMS,
  ANCHORS,
  type FactoryShell,
  type RoomName,
} from '../greybox/factory';
import { factoryPillState, needsYouPulse, PILL, type PillState } from '../nameplate';
import { GE, css } from '../palette';
import { daylightAt, minutesOf, type Daylight } from './daylight';

export interface PainterlyFactory extends FactoryShell {
  /** Advance the lighting (from the clock) and the needs-you pill pulse; allocation-free. */
  tick(timeMs: number): void;
  /** The pill's state; lunch break is not on the factory, so the world says when it is on. */
  setLunch(lunch: boolean): void;
  readonly pillState: PillState;
}

const unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const BOX_VERTICES = unit.getAttribute('position').count;
const tint = new THREE.Color();

/** A box of size `w` by `h` by `d` standing at `x`,`y`,`z`, with one vertex colour. */
function box(x: number, y: number, z: number, w: number, h: number, d: number, hex: number) {
  const g = unit.clone().scale(w, h, d).translate(x, y, z);
  tint.setHex(hex);
  const colors = new Float32Array(BOX_VERTICES * 3);
  for (let i = 0; i < BOX_VERTICES; i++) tint.toArray(colors, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

const top = (room: RoomName): number => ROOMS[room].y + FLOOR_THICKNESS;

/** The fixed work scene in each room (room coordinates are factory-local, like the greybox shell's). */
function sceneGeometries(): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  // Assembly: belt with four stations (planned, coding, tests, review), a robot arm, four workers.
  const a = top('assembly');
  out.push(box(3, a, -3.1, 9, 0.5, 0.9, GE.slate));
  [-0.3, 2.1, 4.5, 6.9].forEach((x, i) => {
    out.push(box(x, a + 0.5, -3.1, 1.1, 0.5, 0.8, [GE.paper, GE.ochre, GE.teal, GE.gaugeGreen][i]!));
    out.push(box(x, a, -1.9, 0.5, 1.1, 0.4, GE.ochre));
    out.push(box(x, a + 1.1, -1.9, 0.36, 0.36, 0.36, GE.paper));
  });
  out.push(box(5.8, a, -1.4, 0.8, 0.5, 0.8, GE.inkSoft));
  out.push(box(5.8, a + 0.5, -1.4, 0.25, 1.6, 0.25, GE.brass));
  out.push(box(5.3, a + 1.9, -1.4, 0.9, 0.2, 0.2, GE.brass));
  // Print room: the printer and a stack of paper.
  const p = top('print');
  out.push(box(-6.2, p, -3.2, 1.6, 1.1, 1, GE.teal));
  out.push(box(-4.6, p, -3.2, 0.7, 0.5, 0.5, GE.paper));
  // Manager's glass office: desk and monitor.
  const o = top('office');
  out.push(box(4, o, -2.8, 1.8, 0.75, 0.8, GE.brass));
  out.push(box(4, o + 0.75, -3, 0.6, 0.45, 0.1, GE.teal));
  // QA crash-test bay: a crash-test car and barriers.
  const q = top('qa');
  out.push(box(-5.2, q, 1.7, 2.2, 0.6, 1, GE.terracotta));
  out.push(box(-5.1, q + 0.6, 1.7, 1.1, 0.4, 0.8, GE.paper));
  out.push(box(-3.1, q, 1.7, 0.3, 0.8, 1.4, GE.ochre));
  // Yard and dock: crates and a pallet.
  const d = top('dock');
  out.push(box(5.5, d, 2.6, 1, 0.8, 1, GE.ochre));
  out.push(box(6.6, d, 2.6, 1, 0.6, 1, GE.brass));
  out.push(box(6, d + 0.8, 2.6, 0.9, 0.7, 0.9, GE.ochre));
  return out;
}

/** Pine positions, factory-local: Town v2's offsets (22,150) (48,170) (100,150) (124,170) of the 140x120 plot. */
export const PINES: readonly { x: number; z: number }[] = [
  { x: -5.5, z: 6 },
  { x: -2.5, z: 7.3 },
  { x: 3.4, z: 6 },
  { x: 6.2, z: 7.3 },
];

function pineGeometries(): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const { x, z } of PINES) {
    out.push(box(x, 0, z, 0.4, 1.4, 0.4, GE.inkSoft));
    const crown = new THREE.ConeGeometry(1.5, 3.4, 8).translate(x, 3, z).toNonIndexed();
    const colors = new Float32Array(crown.getAttribute('position').count * 3);
    tint.setHex(GE.moss).multiplyScalar(0.55);
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
    crown.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    out.push(crown);
  }
  return out;
}

const merged = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry =>
  mergeGeometries(
    parts.map((g) => (g.index ? g.toNonIndexed() : g)),
    false,
  );

const sceneGeo = merged(sceneGeometries());
const pineGeo = merged(pineGeometries());

const PILL_W = 160;
const PILL_H = 40;

function drawPill(canvas: HTMLCanvasElement, state: PillState): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { label, color } = PILL[state];
  ctx.clearRect(0, 0, PILL_W, PILL_H);
  ctx.fillStyle = css(GE.paper);
  ctx.strokeStyle = css(color);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(2, 2, PILL_W - 4, PILL_H - 4, 18);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = css(color);
  ctx.beginPath();
  ctx.arc(20, PILL_H / 2, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = css(GE.ink);
  ctx.font = '700 18px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 36, PILL_H / 2 + 1);
}

let outlineGeo: THREE.BufferGeometry | null = null;

export function createPainterlyFactory(factory: Factory): PainterlyFactory {
  const base = createFactoryShell(factory);
  const group = base.group;
  const dress = new THREE.Group();
  dress.name = 'factory.painterly';

  // The fixed scene and the pines: two vertex-coloured meshes, shared geometry.
  const vertexMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 });
  const scene = new THREE.Mesh(sceneGeo, vertexMat);
  scene.name = 'factory.scene';
  scene.castShadow = true;
  const pines = new THREE.Mesh(pineGeo, vertexMat);
  pines.name = 'factory.pines';
  pines.castShadow = true;

  // Warm light pooled on each room's floor, one thin slab and material per room.
  const pools = ROOM_NAMES.map((name) => {
    const r = ROOMS[name];
    const mat = new THREE.MeshBasicMaterial({ color: GE.ochre });
    const mesh = new THREE.Mesh(unit, mat);
    mesh.name = `factory.light.${name}`;
    mesh.scale.set(r.x1 - r.x0 - 0.6, 0.02, r.z1 - r.z0 - 0.6);
    mesh.position.set((r.x0 + r.x1) / 2, r.y + FLOOR_THICKNESS, (r.z0 + r.z1) / 2);
    return { mesh, mat };
  });

  // Ink outlines (style guide section 6): the hard edges of the shell and the scene, in `--ge-ink`.
  const shellMesh = group.getObjectByName('factory.shell') as THREE.Mesh | undefined;
  if (!outlineGeo && shellMesh) {
    outlineGeo = new THREE.EdgesGeometry(merged([shellMesh.geometry.clone(), sceneGeo.clone()]), 30);
  }
  const outline = outlineGeo ? new THREE.LineSegments(outlineGeo, new THREE.LineBasicMaterial({ color: GE.ink })) : null;
  if (outline) outline.name = 'factory.outline';

  // The status pill, hung under the nameplate over the manager's office.
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  if (canvas) {
    canvas.width = PILL_W;
    canvas.height = PILL_H;
  }
  const pillTexture = canvas ? new THREE.CanvasTexture(canvas) : null;
  if (pillTexture) pillTexture.colorSpace = THREE.SRGBColorSpace;
  const pillMat = new THREE.SpriteMaterial({
    map: pillTexture,
    color: pillTexture ? 0xffffff : PILL.idle.color,
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const pill = new THREE.Sprite(pillMat);
  pill.name = 'factory.pill';
  pill.scale.set(3.2, 0.8, 1);
  pill.position.y = ANCHORS.nameplateY - 1.6;
  pill.renderOrder = 3;
  base.room('office').add(pill);

  dress.add(scene, pines, ...pools.map((p) => p.mesh));
  if (outline) dress.add(outline);
  group.add(dress);

  let current = factory;
  let lunch = false;
  let pillState: PillState | null = null;
  let light: Daylight = daylightAt(minutesOf(Date.now()));
  let lastLightKey = '';
  let lastLightAt = -Infinity;

  const dark = new THREE.Color(GE.slate);
  const lit = new THREE.Color(GE.ochre);

  const applyLight = (): void => {
    for (const { mat } of pools) {
      if (!current.isOpen) mat.color.copy(dark).lerp(tint.setHex(GE.paperShadow), 0.2);
      else mat.color.copy(lit).lerp(tint.setHex(GE.paper), 0.45 - 0.35 * light.warmth);
    }
    vertexMat.color.setScalar(0.65 + 0.35 * light.sun);
  };

  const applyPill = (): void => {
    const next = factoryPillState(current, lunch);
    if (next === pillState) return;
    pillState = next;
    if (canvas) {
      drawPill(canvas, next);
      if (pillTexture) pillTexture.needsUpdate = true;
    } else pillMat.color.setHex(PILL[next].color);
    pillMat.opacity = 1;
  };
  applyLight();
  applyPill();

  return {
    ...base,
    get pillState(): PillState {
      return pillState ?? 'idle';
    },
    setFactory: (f) => {
      current = f;
      base.setFactory(f);
      applyLight();
      applyPill();
    },
    setLunch: (value) => {
      lunch = value;
      applyPill();
    },
    tick: (timeMs) => {
      // The lighting follows the clock: re-read it once a second, redraw only when it moved.
      if (timeMs - lastLightAt >= 1000) {
        lastLightAt = timeMs;
        light = daylightAt(minutesOf(Date.now()));
        const key = `${light.phase}:${Math.round(light.warmth * 100)}:${Math.round(light.sun * 100)}`;
        if (key !== lastLightKey) {
          lastLightKey = key;
          applyLight();
        }
      }
      // The needs-you pill pulses at 1 Hz.
      pillMat.opacity = pillState === 'needs-you' ? 0.6 + 0.4 * needsYouPulse(timeMs) : 1;
    },
    dispose: () => {
      vertexMat.dispose();
      pillMat.dispose();
      pillTexture?.dispose();
      for (const { mat } of pools) mat.dispose();
      (outline?.material as THREE.Material | undefined)?.dispose();
      base.dispose();
    },
  };
}
