/**
 * Visitor meshes: rescue engineers and crew as they travel between HQ and zones.
 * For each visitor, provides pawn (far zoom) and full figure (near zoom),
 * switches between them based on camera distance, and disposes what it owns when done.
 * Figure and go-kart geometry is shared with the figure system (see `figures.ts`), so
 * only the pawn resources, reference-counted here, are disposed with the visit.
 */

import * as THREE from 'three';
import { tagEntity } from './entities';
import { AgentFigure, GoKart, ROLE_COLORS, type FigureStyle } from './figures';
import { buildGreyboxFigure, buildGreyboxGoKart, spinWheels } from './greybox/figures';
import type { VisitKind, VisitState } from './visits';

/** Distance in world units below which to show full detail; above this, show pawn. */
const DETAIL_THRESHOLD = 60;

/** Shared pawn geometry and materials, created with the first visitor and disposed with the last. */
let pawnGeo: THREE.CylinderGeometry | null = null;
const pawnMats = new Map<number, THREE.MeshLambertMaterial>();
let pawnUsers = 0;

function acquirePawn(color: number): THREE.Mesh {
  pawnUsers++;
  pawnGeo ??= new THREE.CylinderGeometry(0.2, 0.24, 0.6, 8);
  let m = pawnMats.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color });
    pawnMats.set(color, m);
  }
  const mesh = new THREE.Mesh(pawnGeo, m);
  mesh.castShadow = true;
  mesh.position.y = 0.3;
  return mesh;
}

function releasePawn(): void {
  if (--pawnUsers > 0) return;
  pawnGeo?.dispose();
  pawnGeo = null;
  for (const mat of pawnMats.values()) mat.dispose();
  pawnMats.clear();
}

/** Color for each visitor kind. */
export function visitKindColor(kind: VisitKind): number {
  if (kind === 'senior') return ROLE_COLORS['rescue-senior'];
  if (kind === 'chief') return ROLE_COLORS['rescue-chief'];
  return ROLE_COLORS['cleaning-crew'];
}

/** One visitor: pawn or full figure, positioned and oriented along its route. */
export class VisitorMesh {
  readonly group = new THREE.Group();
  /** The walking figure of a senior engineer or crew member; null for the go-kart. */
  readonly figure: AgentFigure | null;
  /** The greybox go-kart's wheels; empty for everything else. */
  private wheels: THREE.Mesh[] = [];
  private readonly pawn: THREE.Mesh;
  private readonly full: THREE.Group;
  private showingFull: boolean | undefined = undefined;
  private disposed = false;

  constructor(
    kind: VisitKind,
    color: number = visitKindColor(kind),
    style: FigureStyle = 'painterly',
  ) {
    this.pawn = acquirePawn(color);
    this.pawn.visible = false;
    this.group.add(this.pawn);

    if (kind === 'chief' && style === 'greybox') {
      // The chief engineer rides the go-kart: a seated figure on the kart's seat.
      const kart = buildGreyboxGoKart();
      const rider = buildGreyboxFigure('rescue-chief').object;
      rider.position.set(0, 0.2, -0.3);
      kart.object.add(rider);
      this.wheels = kart.wheels;
      this.figure = null;
      this.full = kart.object;
      tagEntity(this.group, 'car');
    } else if (kind === 'chief') {
      this.figure = null;
      this.full = new GoKart(color).group;
    } else {
      this.figure = new AgentFigure(
        kind === 'senior' ? 'rescue-senior' : 'cleaning-crew',
        color,
        style,
      );
      this.full = this.figure.group;
    }
    this.full.visible = false;
    this.group.add(this.full);
  }

  /** Update position, heading, detail level and walking pose from the visit state and camera distance. */
  setVisitState(state: VisitState, cameraDistance: number, timeMs = 0): void {
    this.group.position.set(state.x, 0, state.z);
    this.group.rotation.y = state.heading;

    const showFull = cameraDistance < DETAIL_THRESHOLD;
    if (showFull !== this.showingFull) {
      this.pawn.visible = !showFull;
      this.full.visible = showFull;
      this.showingFull = showFull;
    }
    // Limbs swing and the body bobs while the figure is on show.
    if (showFull) spinWheels(this.wheels, state.phase !== 'working', timeMs);
    if (showFull) this.figure?.update(timeMs, state.phase === 'working' ? 'idle' : 'walking');
  }

  /** Detach every mesh and release the pawn resources; the last release disposes them. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    this.group.clear();
    releasePawn();
  }
}

/**
 * All visitors in a factory: creates, updates and disposes them as visits start and end.
 * Delegates to a visitor mesh for each active visit.
 */
export class VisitorsMesh {
  readonly group = new THREE.Group();
  private visitors = new Map<string, VisitorMesh>();

  constructor(private readonly style: FigureStyle = 'painterly') {}

  /** Sync visitors: create for new states, update positions, remove gone ones. */
  update(states: VisitState[], cameraDistance: number, timeMs = 0): void {
    const keys = new Set(states.map((s) => s.key));

    for (const [key, visitor] of [...this.visitors]) {
      if (keys.has(key)) continue;
      visitor.dispose();
      this.visitors.delete(key);
    }

    for (const state of states) {
      let visitor = this.visitors.get(state.key);
      if (!visitor) {
        visitor = new VisitorMesh(state.kind, undefined, this.style);
        this.visitors.set(state.key, visitor);
        this.group.add(visitor.group);
      }
      visitor.setVisitState(state, cameraDistance, timeMs);
    }
  }

  /** Free all resources. */
  dispose(): void {
    for (const visitor of this.visitors.values()) visitor.dispose();
    this.visitors.clear();
  }
}
