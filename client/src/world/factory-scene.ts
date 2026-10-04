/**
 * Factory scene: combines zones, agents, docks, and visual state.
 * Manages the 3D representation of one factory and its active issues.
 */

import * as THREE from 'three';
import type { Factory } from '@world/types';
import { createZone, updateZone, dimZone, type ZoneMesh } from './zones';
import { createDock, updateDock, type DockMesh } from './docks';

const OCHRE = 0xdda94b;
const SLATE = 0x4e5d6c;

const TIER_COLORS = {
  bronze: 0xa8683a,
  silver: 0xa9b1b8,
  gold: 0xd9a62e,
};

export interface FactorySceneMesh {
  group: THREE.Group;
  building: THREE.Group;
  zones: Map<string, ZoneMesh>;
  dock: DockMesh | null;
}

/** Create a low-poly factory building with tier-colored roof trim. */
function createBuildingMesh(tier: 'bronze' | 'silver' | 'gold'): THREE.Group {
  const group = new THREE.Group();

  const wallsGeom = new THREE.BoxGeometry(3, 2.5, 2.5);
  const wallsMat = new THREE.MeshLambertMaterial({ color: OCHRE });
  const walls = new THREE.Mesh(wallsGeom, wallsMat);
  walls.position.y = 1.25;
  walls.castShadow = true;
  walls.receiveShadow = true;
  group.add(walls);

  const roofGeom = new THREE.ConeGeometry(2.3, 1.2, 4);
  const roofMat = new THREE.MeshLambertMaterial({ color: TIER_COLORS[tier] });
  const roof = new THREE.Mesh(roofGeom, roofMat);
  roof.position.y = 3.2;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const chimneyGeom = new THREE.CylinderGeometry(0.3, 0.35, 1.5, 8);
  const chimneyMat = new THREE.MeshLambertMaterial({ color: SLATE });
  const chimney = new THREE.Mesh(chimneyGeom, chimneyMat);
  chimney.position.set(0.8, 3.5, -0.8);
  chimney.castShadow = true;
  chimney.receiveShadow = true;
  group.add(chimney);

  const compoundBuilding = new THREE.Group();
  compoundBuilding.add(group);

  return compoundBuilding;
}

export function createFactoryScene(factory: Factory, position: THREE.Vector3): FactorySceneMesh {
  const group = new THREE.Group();
  group.position.copy(position);

  const building = createBuildingMesh(factory.tier);
  group.add(building);

  const zones = new Map<string, ZoneMesh>();
  for (let i = 0; i < factory.zones.length; i++) {
    const zoneData = factory.zones[i];
    const zonePos = new THREE.Vector3(i * 4 - 2, 0, 2);
    const issueNumber = zoneData.agents[0]?.currentIssue || null;
    const zone = createZone(zoneData, zonePos, issueNumber);
    group.add(zone.group);
    zones.set(zoneData.id, zone);

    if (!factory.isOpen || !issueNumber) {
      dimZone(zone, true);
    }
  }

  let dock: DockMesh | null = null;
  if (factory.dockQueue.length > 0) {
    const dockPos = new THREE.Vector3(-3, 0, -2);
    dock = createDock(dockPos, factory.dockQueue);
    group.add(dock.group);
  }

  const scene: FactorySceneMesh = {
    group,
    building,
    zones,
    dock,
  };

  return scene;
}

export function updateFactoryScene(scene: FactorySceneMesh, factory: Factory, deltaTime: number): void {
  for (const zone of scene.zones.values()) {
    const zoneData = factory.zones.find((z) => z.id === Array.from(scene.zones.entries()).find((e) => e[1] === zone)?.[0]);
    if (zoneData) {
      updateZone(zone, zoneData, deltaTime);
      const hasIssue = zoneData.agents.some((a) => a.currentIssue !== null);
      dimZone(zone, !factory.isOpen || !hasIssue);
    }
  }

  if (scene.dock) {
    updateDock(scene.dock, factory.dockQueue);
  }
}
