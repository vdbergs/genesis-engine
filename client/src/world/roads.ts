/**
 * The routes visitors take from HQ to a factory: the street path to its
 * door, then into the building. Routes are in factory-local coordinates (the door faces +z).
 */

import { makeRoute, type Route } from './visits';
import { zoneOffset, type Vec2 } from './visuals';

import { ROAD_END_Z, ROAD_HQ_GAP, ROAD_WIDTH } from '@world/road-consts';
export { ROAD_END_Z, ROAD_HQ_GAP, ROAD_WIDTH };
/** Where visitors turn off the road to walk round the building, on its side clear of dock and press. */
const YARD_Z = 6;
const CORRIDOR_X = 9;
/** The lane behind the building, between its back wall and the zone pads. */
const LANE_Z = -4.2;

/**
 * Waypoints from HQ to a spot at a zone (zone-local `spot`): along the street path to the
 * building's door (`approach`, factory-local), round the building's side along the lane at its
 * back, then onto the pad.
 */
export function visitPoints(approach: readonly Vec2[], zoneX: number, spot: Vec2): Vec2[] {
  return [
    ...approach,
    { x: 0, z: YARD_Z },
    { x: CORRIDOR_X, z: YARD_Z },
    { x: CORRIDOR_X, z: LANE_Z },
    { x: zoneX + spot.x, z: LANE_Z },
    { x: zoneX + spot.x, z: zoneOffset(0, 1).z + spot.z },
  ];
}

export function visitRoute(approach: readonly Vec2[], zoneX: number, spot: Vec2): Route {
  return makeRoute(visitPoints(approach, zoneX, spot));
}
