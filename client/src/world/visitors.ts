/**
 * Visitor meshes: rescue engineers and crew as they travel between HQ and zones.
 * For each visitor, provides pawn (far zoom) and full figure (near zoom),
 * switches between them based on camera distance, and disposes all resources when done.
 */

import * as THREE from 'three';
import { AgentFigure, GoKart, ROLE_COLORS } from './figures';
import type { VisitKind, VisitState } from './visits';

/** Distance in world units below which to show full detail; above this, show pawn. */
const DETAIL_THRESHOLD = 60;

/** Shared geometries and materials for all pawns. */
const pawnGeo = new THREE.CylinderGeometry(0.2, 0.24, 0.6, 8);
const pawnMats = new Map<number, THREE.MeshLambertMaterial>();

function pawnMaterial(color: number): THREE.MeshLambertMaterial {
  let m = pawnMats.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color });
    pawnMats.set(color, m);
  }
  return m;
}

function part(g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = true;
  return mesh;
}

/** Dispose all shared pawn resources. */
function disposePawnResources(): void {
  pawnGeo.dispose();
  for (const mat of pawnMats.values()) mat.dispose();
  pawnMats.clear();
}

/** One visitor: pawn or full figure, positioned and oriented along its route. */
export class VisitorMesh {
  readonly group = new THREE.Group();
  private readonly pawn: THREE.Mesh;
  private readonly fullGroup: THREE.Group;
  private showingFull: boolean | undefined = undefined;

  constructor(kind: VisitKind, color: number) {
    this.pawn = part(pawnGeo, pawnMaterial(color));
    this.pawn.visible = false;
    this.group.add(this.pawn);

    this.fullGroup =
      kind === 'chief'
        ? new GoKart(color).group
        : new AgentFigure(kind === 'senior' ? 'rescue-senior' : 'cleaning-crew', color).group;
    this.fullGroup.visible = false;
    this.group.add(this.fullGroup);
  }

  /** Update position, heading and detail level based on visit state and camera distance. */
  setVisitState(state: VisitState, cameraDistance: number): void {
    this.group.position.set(state.x, 0, state.z);
    this.group.rotation.y = state.heading;

    const showFull = cameraDistance < DETAIL_THRESHOLD;
    if (showFull !== this.showingFull) {
      this.pawn.visible = !showFull;
      this.fullGroup.visible = showFull;
      this.showingFull = showFull;
    }
  }

  /** Free resources: shared geometries stay, figures dispose their own. */
  dispose(): void {
  }
}

/** Color for each visitor kind. */
export function visitKindColor(kind: VisitKind): number {
  if (kind === 'senior') return ROLE_COLORS['rescue-senior'];
  if (kind === 'chief') return ROLE_COLORS['rescue-chief'];
  return ROLE_COLORS['cleaning-crew'];
}

/**
 * All visitors in a factory: creates, updates and disposes them as visits start and end.
 * Delegates to a visitor mesh for each active visit.
 */
export class VisitorsMesh {
  readonly group = new THREE.Group();
  private visitors = new Map<string, VisitorMesh>();

  /** Sync visitors: create for new states, update positions, remove gone ones. */
  update(states: VisitState[], cameraDistance: number): void {
    const keys = new Set(states.map((s) => s.key));

    // Remove visitors no longer in the state.
    for (const [key, visitor] of [...this.visitors]) {
      if (keys.has(key)) continue;
      this.group.remove(visitor.group);
      visitor.dispose();
      this.visitors.delete(key);
    }

    // Update existing or create new visitors.
    for (const state of states) {
      const color = visitKindColor(state.kind);
      let visitor = this.visitors.get(state.key);
      if (!visitor) {
        visitor = new VisitorMesh(state.kind, color);
        this.visitors.set(state.key, visitor);
        this.group.add(visitor.group);
      }
      visitor.setVisitState(state, cameraDistance);
    }
  }

  /** Free all resources. */
  dispose(): void {
    for (const visitor of this.visitors.values()) {
      this.group.remove(visitor.group);
      visitor.dispose();
    }
    this.visitors.clear();
    disposePawnResources();
  }
}
