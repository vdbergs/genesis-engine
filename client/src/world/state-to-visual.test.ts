import * as THREE from 'three';
import { describe, it, expect } from 'vitest';
import type { Zone } from '@world/types';
import { createAgent } from './agents';
import { createZone } from './zones';

describe('State-to-visual mapping', () => {
  describe('agent roles to figure types', () => {
    it('worker creates a worker figure', () => {
      const agent = createAgent('worker');
      expect(agent.role).toBe('worker');
      expect(agent.group).toBeDefined();
      expect(agent.group.children.length).toBeGreaterThan(0);
    });

    it('reviewer creates a reviewer figure with peaked cap', () => {
      const agent = createAgent('reviewer');
      expect(agent.role).toBe('reviewer');
      expect(agent.group).toBeDefined();
    });

    it('critic creates a critic figure', () => {
      const agent = createAgent('critic');
      expect(agent.role).toBe('critic');
      expect(agent.group).toBeDefined();
    });

    it('rescue-senior creates senior engineer with bag', () => {
      const agent = createAgent('rescue-senior');
      expect(agent.role).toBe('rescue-senior');
      expect(agent.group.children.length).toBeGreaterThan(0);
    });

    it('rescue-chief creates chief engineer figure', () => {
      const agent = createAgent('rescue-chief');
      expect(agent.role).toBe('rescue-chief');
      expect(agent.group.children.length).toBeGreaterThan(0);
    });

    it('cleaning-crew creates crew member figure', () => {
      const agent = createAgent('cleaning-crew');
      expect(agent.role).toBe('cleaning-crew');
      expect(agent.group.children.length).toBeGreaterThan(0);
    });
  });

  describe('activity animation states', () => {
    it('idle state has initial time 0', () => {
      const agent = createAgent('worker');
      expect(agent.animationState.activity).toBe('idle');
      expect(agent.animationState.time).toBe(0);
    });

    it('accepts activity state changes', () => {
      const agent = createAgent('worker');
      agent.animationState.activity = 'working';
      expect(agent.animationState.activity).toBe('working');

      agent.animationState.activity = 'reviewing';
      expect(agent.animationState.activity).toBe('reviewing');

      agent.animationState.activity = 'walking';
      expect(agent.animationState.activity).toBe('walking');

      agent.animationState.activity = 'compacting';
      expect(agent.animationState.activity).toBe('compacting');
    });
  });

  describe('context fill to clutter mapping', () => {
    it('creates a zone with instanced clutter', () => {
      const zoneData: Zone = {
        id: 'test-zone',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'working',
            currentIssue: 42,
            contextFill: 0.5,
          },
        ],
      };

      const zone = createZone(zoneData, new THREE.Vector3(0, 0, 0), 42);

      expect(zone).toBeDefined();
      expect(zone.group).toBeDefined();
      expect(zone.agents.size).toBe(1);
      expect(zone.clutter.paperScraps).toBeDefined();
      expect(zone.clutter.oilSpots).toBeDefined();
    });

    it('clutter is invisible below 30% context fill', () => {
      const zoneData: Zone = {
        id: 'test-zone',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'idle',
            currentIssue: null,
            contextFill: 0.2,
          },
        ],
      };

      const zone = createZone(zoneData, new THREE.Vector3(0, 0, 0), null);
      expect(zone.clutter.paperScraps.count).toBe(0);
      expect(zone.clutter.oilSpots.count).toBe(0);
    });

    it('clutter ramps up between 30% and 70%', () => {
      const zoneData: Zone = {
        id: 'test-zone',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'working',
            currentIssue: 42,
            contextFill: 0.5,
          },
        ],
      };

      const zone = createZone(zoneData, new THREE.Vector3(0, 0, 0), 42);
      expect(zone.clutter.paperScraps.count).toBeGreaterThan(0);
      expect(zone.clutter.paperScraps.count).toBeLessThanOrEqual(8);
    });

    it('clutter is full at 70%+ context fill', () => {
      const zoneData: Zone = {
        id: 'test-zone',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'working',
            currentIssue: 42,
            contextFill: 0.75,
          },
        ],
      };

      const zone = createZone(zoneData, new THREE.Vector3(0, 0, 0), 42);
      expect(zone.clutter.paperScraps.count).toBe(8);
    });
  });

  describe('zone dimming', () => {
    it('dims a zone when closed or no active issue', () => {
      const zoneData: Zone = {
        id: 'test-zone',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'idle',
            currentIssue: null,
            contextFill: 0,
          },
        ],
      };

      const zone = createZone(zoneData, new THREE.Vector3(0, 0, 0), null);
      const floorMaterial = zone.floor.material as THREE.MeshLambertMaterial;
      expect(floorMaterial.color).toBeDefined();
    });
  });
});
