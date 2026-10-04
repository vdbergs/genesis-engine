/**
 * 3D mesh builders for world objects: HQ, factory buildings, nameplates.
 *
 * Uses low-poly placeholder geometry; real assets will be swapped later.
 * All meshes are built with shadow support and are positioned at y=0 (ground level).
 */

import * as THREE from 'three';
import type { Usage, NameplateState } from '@world/types';

// Color palette from main.ts
const COLORS = {
  sky: 0xe9dcc3,
  ground: 0x9fae84,
  sun: 0xfff1d6,
  pad: 0xd8cfb8,
  // Building colors
  hqBase: 0xa89968,
  hqTop: 0x6b5b45,
  factoryBase: 0x8b7355,
  factoryOpen: 0x4a4a4a,
  factoryClosed: 0x2d2416,
};

/**
 * Create the HQ building: a tower with a fuel-gauge prop on top.
 * The gauge needle is positioned and colored based on usage (green, amber, red).
 */
export function createHQ(usage: Usage): THREE.Group {
  const hq = new THREE.Group();
  hq.position.y = 0;

  // HQ base: simple tower
  const baseGeom = new THREE.BoxGeometry(8, 16, 8);
  const baseMat = new THREE.MeshLambertMaterial({ color: COLORS.hqBase });
  const base = new THREE.Mesh(baseGeom, baseMat);
  base.position.y = 8;
  base.castShadow = true;
  base.receiveShadow = true;
  hq.add(base);

  // HQ roof: cone
  const roofGeom = new THREE.ConeGeometry(5, 8, 12);
  const roofMat = new THREE.MeshLambertMaterial({ color: COLORS.hqTop });
  const roof = new THREE.Mesh(roofGeom, roofMat);
  roof.position.y = 20;
  roof.castShadow = true;
  roof.receiveShadow = true;
  hq.add(roof);

  // Fuel gauge: a vertical cylinder with a needle
  const gaugeHeight = 6;
  const gaugeGeom = new THREE.CylinderGeometry(1.5, 1.5, gaugeHeight, 16);
  const gaugeColor = getGaugeColor(usage.alertLevel);
  const gaugeMat = new THREE.MeshLambertMaterial({ color: gaugeColor });
  const gauge = new THREE.Mesh(gaugeGeom, gaugeMat);
  gauge.position.set(0, 24, 0);
  gauge.castShadow = true;
  gauge.receiveShadow = true;
  hq.add(gauge);

  // Gauge needle: scales with usage level
  const needleGeom = new THREE.BoxGeometry(0.3, gaugeHeight * 0.8, 0.3);
  const needleMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const needle = new THREE.Mesh(needleGeom, needleMat);
  // Position needle based on usage fraction (0 = bottom, 1 = top)
  const needleY = 20.5 + gaugeHeight * (usage.weeklyFraction * 0.8);
  needle.position.set(0, needleY, 1);
  needle.castShadow = true;
  needle.receiveShadow = true;
  hq.add(needle);

  // Store the needle for updates
  Object.assign(hq.userData, { needle, gauge });

  return hq;
}

/**
 * Create a factory building: a simple structure with open/closed appearance.
 * Open: lights on, shutter up. Closed: lights off, shutter down.
 */
export function createFactoryBuilding(isOpen: boolean): THREE.Group {
  const factory = new THREE.Group();
  factory.position.y = 0;

  // Main building: box
  const buildingGeom = new THREE.BoxGeometry(6, 8, 6);
  const buildingColor = isOpen ? COLORS.factoryBase : COLORS.factoryClosed;
  const buildingMat = new THREE.MeshLambertMaterial({ color: buildingColor });
  const building = new THREE.Mesh(buildingGeom, buildingMat);
  building.position.y = 4;
  building.castShadow = true;
  building.receiveShadow = true;
  factory.add(building);

  // Roof
  const roofGeom = new THREE.ConeGeometry(4, 4, 8);
  const roofColor = isOpen ? 0x6b5b45 : 0x3d3428;
  const roofMat = new THREE.MeshLambertMaterial({ color: roofColor });
  const roof = new THREE.Mesh(roofGeom, roofMat);
  roof.position.y = 10;
  roof.castShadow = true;
  roof.receiveShadow = true;
  factory.add(roof);

  // Shutter: small plane in front, raised if open
  const shutterGeom = new THREE.BoxGeometry(5, 3, 0.2);
  const shutterMat = new THREE.MeshLambertMaterial({
    color: isOpen ? 0xcccccc : 0x4a4a4a,
  });
  const shutter = new THREE.Mesh(shutterGeom, shutterMat);
  shutter.position.set(0, isOpen ? 6 : 2.5, 3.1);
  shutter.castShadow = true;
  shutter.receiveShadow = true;
  factory.add(shutter);

  // Window: lit if open
  if (isOpen) {
    const windowGeom = new THREE.BoxGeometry(3, 2, 0.3);
    const windowMat = new THREE.MeshLambertMaterial({ color: 0xffff99, emissive: 0xffff66 });
    const window = new THREE.Mesh(windowGeom, windowMat);
    window.position.set(0, 5, 3.2);
    factory.add(window);
  }

  // Store the state for updates
  Object.assign(factory.userData, { isOpen, building, shutter });

  return factory;
}

/**
 * Create a nameplate: a canvas texture with the factory name and state,
 * rendered as a plane that faces the camera (billboard).
 */
export function createNameplate(name: string, state: NameplateState): THREE.Mesh {
  // Canvas texture for the nameplate
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create canvas context');

  // Background
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Text
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Text color based on state
  const textColor = state === 'needs-you' ? '#ff4444' : '#ffffff';
  ctx.fillStyle = textColor;

  // Factory name
  ctx.fillText(name, canvas.width / 2, 20);

  // State label
  ctx.font = '16px sans-serif';
  let stateLabel = '';
  if (state === 'paused-awaiting-CEO') {
    stateLabel = 'Paused · awaiting CEO';
  } else if (state === 'needs-you') {
    stateLabel = 'Needs you';
  } else {
    stateLabel = 'Normal';
  }
  ctx.fillText(stateLabel, canvas.width / 2, 48);

  // Create texture
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;

  // Create billboard plane
  const geom = new THREE.PlaneGeometry(6, 1.5);
  const mat = new THREE.MeshLambertMaterial({
    map: texture,
    transparent: true,
    side: THREE.DoubleSide,
  });

  const plane = new THREE.Mesh(geom, mat);
  plane.position.y = 11; // Above the building
  plane.userData.isBillboard = true;
  plane.userData.state = state;
  plane.userData.canvas = canvas;

  return plane;
}

/**
 * Update a nameplate when the state changes.
 */
export function updateNameplate(nameplate: THREE.Mesh, name: string, state: NameplateState): void {
  // Dispose old texture
  if (nameplate.material instanceof THREE.MeshLambertMaterial) {
    const mat = nameplate.material as THREE.MeshLambertMaterial & { map: THREE.Texture | null };
    if (mat.map) mat.map.dispose();
    nameplate.material.dispose();
  }

  // Create new nameplate
  const newNameplate = createNameplate(name, state);
  nameplate.geometry = newNameplate.geometry;
  nameplate.material = newNameplate.material;
  nameplate.userData = newNameplate.userData;
}


/**
 * Update a factory building when its open/closed state changes.
 */
export function updateFactoryBuilding(building: THREE.Group, isOpen: boolean): void {
  const wasOpen = building.userData.isOpen as boolean;

  if (wasOpen !== isOpen) {
    building.userData.isOpen = isOpen;

    const buildingMesh = building.userData.building as THREE.Mesh;
    const shutter = building.userData.shutter as THREE.Mesh;

    if (buildingMesh && buildingMesh.material instanceof THREE.MeshLambertMaterial) {
      buildingMesh.material.color.setHex(
        isOpen ? COLORS.factoryBase : COLORS.factoryClosed,
      );
    }

    if (shutter) {
      shutter.position.y = isOpen ? 6 : 2.5;
      if (shutter.material instanceof THREE.MeshLambertMaterial) {
        shutter.material.color.setHex(isOpen ? 0xcccccc : 0x4a4a4a);
      }

      // Remove old window if any
      const oldWindow = building.children.find(
        (c) => c instanceof THREE.Mesh && c !== buildingMesh && c !== shutter,
      );
      if (oldWindow) building.remove(oldWindow);

      // Add window if now open
      if (isOpen) {
        const windowGeom = new THREE.BoxGeometry(3, 2, 0.3);
        const windowMat = new THREE.MeshLambertMaterial({
          color: 0xffff99,
          emissive: 0xffff66,
        });
        const window = new THREE.Mesh(windowGeom, windowMat);
        window.position.set(0, 5, 3.2);
        building.add(window);
      }
    }
  }
}

/**
 * Get the gauge color based on alert level.
 */
function getGaugeColor(alertLevel: 'green' | 'amber' | 'red'): number {
  switch (alertLevel) {
    case 'green':
      return 0x4ade80;
    case 'amber':
      return 0xfbbf24;
    case 'red':
      return 0xf87171;
  }
}

interface MaterialWithMap extends THREE.Material {
  map: THREE.Texture | null;
}

/**
 * Dispose of all meshes in a group and their geometries/materials.
 */
export function disposeMeshes(group: THREE.Group | THREE.Mesh): void {
  if (group instanceof THREE.Group) {
    group.children.forEach((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (child.material instanceof THREE.MeshLambertMaterial) {
          const mat = child.material as MaterialWithMap;
          if (mat.map) mat.map.dispose();
          child.material.dispose();
        } else if (Array.isArray(child.material)) {
          child.material.forEach((mat) => {
            const matWithMap = mat as MaterialWithMap;
            if (matWithMap.map) matWithMap.map.dispose();
            mat.dispose();
          });
        }
      }
      if (child instanceof THREE.Group) {
        disposeMeshes(child);
      }
    });
  } else if (group instanceof THREE.Mesh) {
    group.geometry.dispose();
    if (group.material instanceof THREE.MeshLambertMaterial) {
      const mat = group.material as MaterialWithMap;
      if (mat.map) mat.map.dispose();
      group.material.dispose();
    } else if (Array.isArray(group.material)) {
      group.material.forEach((mat) => {
        const matWithMap = mat as MaterialWithMap;
        if (matWithMap.map) matWithMap.map.dispose();
        mat.dispose();
      });
    }
  }
}
