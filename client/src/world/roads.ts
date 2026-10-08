/**
 * Roads from HQ to each factory, and the routes visitors take along them. All in
 * factory-local coordinates: the building faces HQ, so local +z points down the
 * road, and the road's length follows from the factory's slot distance.
 */

import * as THREE from 'three';
import { tagEntity } from './entities';
import { GE } from './palette';
import { greyboxMaterials } from './greybox/palette';
import type { FigureStyle } from './figures';
import { makeRoute, type Route } from './visits';
import { zoneOffset, type Vec2 } from './visuals';

/** The road stops this far from the HQ centre (its plinth) and at the factory's front yard. */
export const ROAD_HQ_GAP = 8;
export const ROAD_END_Z = 4.5;
export const ROAD_WIDTH = 2.4;
/** Where visitors turn off the road to walk round the building, on its side clear of dock and press. */
const YARD_Z = 6;
const CORRIDOR_X = 9;
/** The lane behind the building, between its back wall and the zone pads. */
const LANE_Z = -4.2;

/** Local z where the road meets HQ for a factory `distance` from HQ. */
export function roadStartZ(distance: number): number {
  return distance - ROAD_HQ_GAP;
}

/** Road length for a factory `distance` from HQ; never negative. */
export function roadLength(distance: number): number {
  return Math.max(roadStartZ(distance) - ROAD_END_Z, 0);
}

/**
 * Waypoints from HQ to a spot at a zone (zone-local `spot`): down the road, round the
 * building's side along the lane at its back, then onto the pad.
 */
export function visitPoints(distance: number, zoneX: number, spot: Vec2): Vec2[] {
  return [
    { x: 0, z: roadStartZ(distance) },
    { x: 0, z: YARD_Z },
    { x: CORRIDOR_X, z: YARD_Z },
    { x: CORRIDOR_X, z: LANE_Z },
    { x: zoneX + spot.x, z: LANE_Z },
    { x: zoneX + spot.x, z: zoneOffset(0, 1).z + spot.z },
  ];
}

export function visitRoute(distance: number, zoneX: number, spot: Vec2): Route {
  return makeRoute(visitPoints(distance, zoneX, spot));
}

const stripGeo = new THREE.BoxGeometry(1, 1, 1);
const painterlyMats = {
  strip: new THREE.MeshLambertMaterial({ color: GE.slate }),
  dash: new THREE.MeshLambertMaterial({ color: GE.paper }),
};
/** Greybox roads: flat dark-grey strips with light dashes, from the shared palette. */
const greyboxMats = { strip: greyboxMaterials.road, dash: greyboxMaterials.roadDash };
const DASH_LENGTH = 1;
const DASH_PITCH = 2.4;

/**
 * A two-lane road: a slate strip with a dashed paper centre line. The strip shares
 * geometry and material; only the dashes (one instanced mesh) are owned.
 */
export class RoadMesh {
  readonly group = tagEntity(new THREE.Group(), 'road');
  private dashes: THREE.InstancedMesh | null = null;
  private readonly strip: THREE.Mesh;
  private readonly dashMat: THREE.Material;

  constructor(length: number, style: FigureStyle = 'painterly') {
    const mats = style === 'greybox' ? greyboxMats : painterlyMats;
    this.strip = new THREE.Mesh(stripGeo, mats.strip);
    this.strip.name = 'road.strip';
    this.dashMat = mats.dash;
    this.strip.receiveShadow = true;
    this.group.add(this.strip);
    this.setLength(length);
  }

  /** Lay the road from the factory's front yard out to length `length` towards HQ. */
  setLength(length: number): void {
    this.group.visible = length > 0;
    this.strip.scale.set(ROAD_WIDTH, 0.05, Math.max(length, 0.001));
    this.strip.position.set(0, 0.025, ROAD_END_Z + length / 2);
    if (this.dashes) {
      this.group.remove(this.dashes);
      this.dashes.dispose();
      this.dashes = null;
    }
    const count = Math.floor(length / DASH_PITCH);
    if (count === 0) return;
    const dashes = new THREE.InstancedMesh(stripGeo, this.dashMat, count);
    dashes.name = 'road.dashes';
    const m = new THREE.Matrix4();
    const s = new THREE.Vector3(0.12, 0.02, DASH_LENGTH);
    for (let i = 0; i < count; i++) {
      m.compose(
        new THREE.Vector3(0, 0.055, ROAD_END_Z + (i + 0.5) * (length / count)),
        new THREE.Quaternion(),
        s,
      );
      dashes.setMatrixAt(i, m);
    }
    dashes.frustumCulled = false;
    this.dashes = dashes;
    this.group.add(dashes);
  }

  get dashCount(): number {
    return this.dashes?.count ?? 0;
  }

  get length(): number {
    return this.strip.scale.z;
  }

  dispose(): void {
    this.dashes?.dispose();
    this.dashes = null;
  }
}
