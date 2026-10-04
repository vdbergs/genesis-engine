/**
 * Zone visualization: work areas where agents labor, with clutter that builds up.
 * Context fill drives clutter count procedurally: 0-30% = clean, 30%-70% = ramping up, 70%+ = full.
 */

import * as THREE from 'three';
import type { Zone } from '@world/types';
import { createAgent, updateAgentAnimation } from './agents';

const PAPER = 0xf3e7cf;
const SCRAP = 0xefe3c4;
const OIL = 0x2b2622;

export interface ZoneMesh {
  group: THREE.Group;
  floor: THREE.Mesh;
  agents: Map<string, ReturnType<typeof createAgent>>;
  clutter: {
    paperScraps: THREE.InstancedMesh;
    oilSpots: THREE.InstancedMesh;
  };
  whiteboardText: string;
  contextFill: number;
}

/** Count clutter items based on context fill (0-1). None below 30%, full near 70%. */
function getClutterCount(contextFill: number, maxCount: number = 8): number {
  if (contextFill < 0.3) return 0;
  if (contextFill > 0.7) return maxCount;
  const scaled = (contextFill - 0.3) / 0.4;
  return Math.round(scaled * maxCount);
}

/** Create a single paper scrap quad with random size and rotation. */
function createPaperScrapGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(0.3, 0.2);
  geometry.rotateX(-Math.PI / 2.2);
  return geometry;
}

/** Create a small oil spot decal. */
function createOilSpotGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CircleGeometry(0.15, 8);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

export function createZone(zoneData: Zone, position: THREE.Vector3, issueNumber: number | null): ZoneMesh {
  const group = new THREE.Group();
  group.position.copy(position);

  const floorGeom = new THREE.CircleGeometry(3, 16);
  const floorMat = new THREE.MeshLambertMaterial({ color: PAPER });
  const floor = new THREE.Mesh(floorGeom, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.01;
  floor.receiveShadow = true;
  group.add(floor);

  const papersGeom = createPaperScrapGeometry();
  const papersMat = new THREE.MeshLambertMaterial({ color: SCRAP });
  const paperScraps = new THREE.InstancedMesh(papersGeom, papersMat, 8);
  paperScraps.position.y = 0.02;
  group.add(paperScraps);

  const oilGeom = createOilSpotGeometry();
  const oilMat = new THREE.MeshLambertMaterial({ color: OIL });
  const oilSpots = new THREE.InstancedMesh(oilGeom, oilMat, 8);
  oilSpots.position.y = 0.015;
  group.add(oilSpots);

  const agents = new Map<string, ReturnType<typeof createAgent>>();
  for (const agent of zoneData.agents) {
    const agentMesh = createAgent(agent.role);
    const offsetAngle = (agents.size * Math.PI) / (zoneData.agents.length + 1);
    agentMesh.group.position.set(Math.cos(offsetAngle) * 1.5, 0, Math.sin(offsetAngle) * 1.5);
    group.add(agentMesh.group);
    agents.set(agent.id, agentMesh);
  }

  const zone: ZoneMesh = {
    group,
    floor,
    agents,
    clutter: { paperScraps, oilSpots },
    whiteboardText: issueNumber ? `#${issueNumber}` : '',
    contextFill: Math.max(...zoneData.agents.map((a) => a.contextFill), 0),
  };

  updateClutter(zone);
  return zone;
}

/** Update zone visualization based on agent state and context fill. */
export function updateZone(zone: ZoneMesh, zoneData: Zone, deltaTime: number): void {
  const maxContextFill = Math.max(...zoneData.agents.map((a) => a.contextFill), 0);
  zone.contextFill = maxContextFill;

  for (const agent of zoneData.agents) {
    const mesh = zone.agents.get(agent.id);
    if (mesh) {
      updateAgentAnimation(mesh, deltaTime);
      mesh.animationState.activity = agent.activity;
    }
  }

  updateClutter(zone);
}

/** Update clutter visibility based on context fill. */
function updateClutter(zone: ZoneMesh): void {
  const paperCount = getClutterCount(zone.contextFill, 8);
  const oilCount = getClutterCount(zone.contextFill * 0.7, 6);

  zone.clutter.paperScraps.count = paperCount;
  zone.clutter.oilSpots.count = oilCount;

  const matrix = new THREE.Matrix4();
  for (let i = 0; i < paperCount; i++) {
    const angle = (i / (paperCount + 1)) * Math.PI * 2;
    const distance = 1.2 + Math.random() * 1.2;
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const rotation = Math.random() * Math.PI * 2;

    matrix.makeTranslation(x, 0.02 + Math.random() * 0.01, z);
    const rot = new THREE.Matrix4().makeRotationY(rotation);
    matrix.multiplyMatrices(matrix, rot);
    zone.clutter.paperScraps.setMatrixAt(i, matrix);
  }
  if (paperCount > 0) {
    zone.clutter.paperScraps.instanceMatrix.needsUpdate = true;
  }

  for (let i = 0; i < oilCount; i++) {
    const angle = (i / (oilCount + 1)) * Math.PI * 2;
    const distance = 0.8 + Math.random() * 1.5;
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;

    matrix.makeTranslation(x, 0.015, z);
    zone.clutter.oilSpots.setMatrixAt(i, matrix);
  }
  if (oilCount > 0) {
    zone.clutter.oilSpots.instanceMatrix.needsUpdate = true;
  }
}

/** Dim a zone when it has no active issue. */
export function dimZone(zone: ZoneMesh, dim: boolean): void {
  const dimColor = dim ? 0x8c8576 : 0xf3e7cf;
  (zone.floor.material as THREE.MeshLambertMaterial).color.setHex(dimColor);
  (zone.floor.material as THREE.MeshLambertMaterial).needsUpdate = true;

  if (dim) {
    zone.agents.forEach((agent) => {
      agent.group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          (child.material as THREE.Material).opacity = 0.5;
          (child.material as THREE.Material).transparent = true;
          (child.material as THREE.Material).needsUpdate = true;
        }
      });
    });
  }
}
