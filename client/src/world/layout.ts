/**
 * World layout: deterministic placement of factories around HQ.
 *
 * Factories are placed on a ring at a stable distance from HQ, with positions
 * determined by a seeded hash of the factory ID so the layout is consistent
 * regardless of the order factories are added or removed.
 */

import type { Factory } from '@world/types';

/** Position in 3D space. */
export interface Position {
  x: number;
  y: number;
  z: number;
}

/** Placement of a factory. */
export interface FactoryPlacement {
  factoryId: string;
  position: Position;
}

/**
 * Simple deterministic hash of a string, returning a value 0-1.
 * Uses a FNV-1a variant for better distribution.
 */
function hashString(str: string): number {
  let hash = 2166136261; // FNV offset basis
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return ((hash >>> 0) % 10000) / 10000;
}

/**
 * Place a factory on a ring around HQ at a stable position.
 * The position is determined by the factory ID, not insertion order.
 *
 * @param factoryId - Unique factory identifier
 * @param totalFactories - Total number of factories to place (affects ring radius)
 * @returns Position in world space (HQ is at origin)
 */
export function placeFactory(factoryId: string, totalFactories: number): Position {
  // Ring radius grows with the number of factories, from 30 to 80 units
  // This keeps even large factory sets looking reasonable.
  const minRadius = 30;
  const maxRadius = 80;
  const radiusGrowth = (totalFactories - 1) / 20; // 20 factories is the target max
  const radius = minRadius + (maxRadius - minRadius) * Math.min(radiusGrowth, 1);

  // Hash the factory ID to get a stable angle around the ring
  const angleHash = hashString(factoryId);
  const angle = angleHash * Math.PI * 2; // 0 to 2π

  // Position on the ring; y is height (0 = ground), xz is the ring
  const x = Math.cos(angle) * radius;
  const z = Math.sin(angle) * radius;
  const y = 0; // Buildings sit on the ground

  return { x, y, z };
}

/**
 * Place all factories in the world.
 * Returns placements in the same order as the input factories.
 */
export function placeFactories(factories: Factory[]): FactoryPlacement[] {
  const totalFactories = factories.length;
  return factories.map((factory) => ({
    factoryId: factory.id,
    position: placeFactory(factory.id, totalFactories),
  }));
}

/**
 * Check if two positions overlap (distance less than minDist).
 * Used for testing layout stability.
 */
export function positionsOverlap(pos1: Position, pos2: Position, minDist: number): boolean {
  const dx = pos1.x - pos2.x;
  const dy = pos1.y - pos2.y;
  const dz = pos1.z - pos2.z;
  const distSquared = dx * dx + dy * dy + dz * dz;
  return distSquared < minDist * minDist;
}

/**
 * Get the bounding sphere of all factory positions.
 * Used for camera framing.
 */
export function getBounds(placements: FactoryPlacement[]): { center: Position; radius: number } {
  if (placements.length === 0) {
    return { center: { x: 0, y: 0, z: 0 }, radius: 10 };
  }

  // All factories are on a ring at y=0, so the center is always the origin
  const center = { x: 0, y: 0, z: 0 };

  // Radius is the distance from origin to any factory, plus a small buffer
  const firstPos = placements[0].position;
  const distToFactory = Math.sqrt(firstPos.x * firstPos.x + firstPos.z * firstPos.z);
  const radius = distToFactory + 10; // 10-unit buffer

  return { center, radius };
}
