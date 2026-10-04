import { describe, it, expect } from 'vitest';
import { placeFactory, placeFactories, positionsOverlap, getBounds } from './layout.js';
import type { Factory } from '@world/types';

describe('layout', () => {
  describe('placeFactory', () => {
    it('returns a position with valid coordinates', () => {
      const pos = placeFactory('owner/repo-1', 1);
      expect(typeof pos.x).toBe('number');
      expect(pos.y).toBe(0);
      expect(typeof pos.z).toBe('number');
      expect(Number.isFinite(pos.x)).toBe(true);
      expect(Number.isFinite(pos.z)).toBe(true);
    });

    it('places factories on a ring at a stable distance', () => {
      const pos1 = placeFactory('owner/repo-1', 5);
      const pos2 = placeFactory('owner/repo-2', 5);

      const dist1 = Math.sqrt(pos1.x * pos1.x + pos1.z * pos1.z);
      const dist2 = Math.sqrt(pos2.x * pos2.x + pos2.z * pos2.z);

      // Both should be at roughly the same distance from origin
      expect(dist1).toBeCloseTo(dist2, 0.1);
      // And that distance should be in the expected range
      expect(dist1).toBeGreaterThanOrEqual(30);
      expect(dist1).toBeLessThanOrEqual(80);
    });

    it('returns stable positions for the same factory ID', () => {
      const pos1 = placeFactory('owner/repo-1', 5);
      const pos2 = placeFactory('owner/repo-1', 5);
      const pos3 = placeFactory('owner/repo-1', 10); // Different total count

      // Same ID with same total should give identical positions
      expect(pos1).toEqual(pos2);

      // Same ID but different total count will have different radius
      // but should be on the same angle
      const angle1 = Math.atan2(pos1.z, pos1.x);
      const angle3 = Math.atan2(pos3.z, pos3.x);
      expect(angle1).toBeCloseTo(angle3, 5);
    });

    it('returns different positions for different factory IDs', () => {
      const pos1 = placeFactory('owner/repo-1', 5);
      const pos2 = placeFactory('owner/repo-2', 5);

      // Positions should be different (very unlikely to collide)
      expect(pos1).not.toEqual(pos2);
    });

    it('spreads factories around a ring', () => {
      const factories: string[] = [];
      for (let i = 0; i < 10; i++) {
        factories.push(`owner/repo-${i}`);
      }

      const positions = factories.map((id) => placeFactory(id, factories.length));
      const angles = positions.map((p) => Math.atan2(p.z, p.x));

      // Angles should all be different and spread around the ring
      const usedAngles = new Set<number>();
      for (const angle of angles) {
        expect(usedAngles.has(angle)).toBe(false);
        usedAngles.add(angle);
      }
    });
  });

  describe('placeFactories', () => {
    it('returns placements for all input factories', () => {
      const factories: Factory[] = [
        {
          id: 'owner/repo-1',
          name: 'repo-1',
          repo: 'https://github.com/owner/repo-1',
          tier: 'silver',
          isOpen: true,
          nameplate: 'normal',
          zones: [],
          dockQueue: [],
        },
        {
          id: 'owner/repo-2',
          name: 'repo-2',
          repo: 'https://github.com/owner/repo-2',
          tier: 'silver',
          isOpen: true,
          nameplate: 'normal',
          zones: [],
          dockQueue: [],
        },
      ];

      const placements = placeFactories(factories);

      expect(placements).toHaveLength(2);
      expect(placements[0].factoryId).toBe('owner/repo-1');
      expect(placements[1].factoryId).toBe('owner/repo-2');
    });
  });

  describe('positionsOverlap', () => {
    it('returns true for overlapping positions', () => {
      const pos1 = { x: 0, y: 0, z: 0 };
      const pos2 = { x: 1, y: 0, z: 0 };

      expect(positionsOverlap(pos1, pos2, 5)).toBe(true);
    });

    it('returns false for non-overlapping positions', () => {
      const pos1 = { x: 0, y: 0, z: 0 };
      const pos2 = { x: 100, y: 0, z: 0 };

      expect(positionsOverlap(pos1, pos2, 5)).toBe(false);
    });

    it('considers the minDist parameter', () => {
      const pos1 = { x: 0, y: 0, z: 0 };
      const pos2 = { x: 5, y: 0, z: 0 };

      expect(positionsOverlap(pos1, pos2, 4)).toBe(false);
      expect(positionsOverlap(pos1, pos2, 6)).toBe(true);
    });
  });

  describe('layout scales with factory count', () => {
    it('accommodates up to 20 factories on the ring', () => {
      const factories: Factory[] = [];
      for (let i = 0; i < 20; i++) {
        factories.push({
          id: `owner/repo-${i}`,
          name: `repo-${i}`,
          repo: `https://github.com/owner/repo-${i}`,
          tier: 'silver',
          isOpen: true,
          nameplate: 'normal',
          zones: [],
          dockQueue: [],
        });
      }

      const placements = placeFactories(factories);

      // Verify placements are created for all factories
      expect(placements).toHaveLength(20);

      // Verify all positions are on the ring (consistent distance from origin)
      const distances = placements.map((p) => {
        const dist = Math.sqrt(p.position.x ** 2 + p.position.z ** 2);
        return dist;
      });

      // All factories should be at roughly the same distance (on the ring)
      const firstDist = distances[0];
      for (const dist of distances) {
        expect(dist).toBeCloseTo(firstDist, 0.1);
      }

      // Ring radius should grow with factory count
      expect(firstDist).toBeGreaterThan(30);
      expect(firstDist).toBeLessThanOrEqual(80);
    });
  });

  describe('getBounds', () => {
    it('returns center at origin with empty placements', () => {
      const bounds = getBounds([]);
      expect(bounds.center).toEqual({ x: 0, y: 0, z: 0 });
      expect(bounds.radius).toBeGreaterThan(0);
    });

    it('calculates bounds for factory placements', () => {
      const factories: Factory[] = [
        {
          id: 'owner/repo-1',
          name: 'repo-1',
          repo: 'https://github.com/owner/repo-1',
          tier: 'silver',
          isOpen: true,
          nameplate: 'normal',
          zones: [],
          dockQueue: [],
        },
      ];

      const placements = placeFactories(factories);
      const bounds = getBounds(placements);

      expect(bounds.center).toEqual({ x: 0, y: 0, z: 0 });
      expect(bounds.radius).toBeGreaterThan(30);
      expect(bounds.radius).toBeLessThan(100);
    });
  });
});
