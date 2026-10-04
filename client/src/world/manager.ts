/**
 * World manager: handles building, updating, and disposing the 3D world.
 *
 * Syncs the world state with a WorldSnapshot, managing factory placements,
 * meshes, nameplates, and user interactions (click, hover).
 */

import * as THREE from 'three';
import type { WorldSnapshot, Factory } from '@world/types';
import { placeFactories } from './layout.js';
import {
  createHQ,
  createFactoryBuilding,
  createNameplate,
  updateNameplate,
  updateFactoryBuilding,
  disposeMeshes,
} from './meshes.js';

/** Factory placement with its 3D objects. */
interface WorldFactory {
  factory: Factory;
  group: THREE.Group;
  building: THREE.Group;
  nameplate: THREE.Mesh;
  raycasting: boolean; // True if this factory can be raycasted (not disposing)
}

/** World manager state. */
export class WorldManager {
  private scene: THREE.Scene;
  private camera: THREE.Camera;
  private raycaster = new THREE.Raycaster();
  private factories = new Map<string, WorldFactory>();
  private hq: THREE.Group | null = null;
  private canvas: HTMLCanvasElement;
  private selectedFactory: string | null = null;
  private hoveredFactory: string | null = null;

  constructor(scene: THREE.Scene, camera: THREE.Camera, canvas: HTMLCanvasElement) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;

    this.setupEventListeners();
  }

  /**
   * Sync the world with a new snapshot.
   * Adds, removes, and updates factories as needed.
   */
  public updateSnapshot(snapshot: WorldSnapshot): void {
    // Update HQ
    this.updateHQ(snapshot);

    // Track which factories should exist
    const desiredFactoryIds = new Set(snapshot.factories.map((f) => f.id));
    const currentFactoryIds = new Set(this.factories.keys());

    // Remove factories that are no longer in the snapshot
    for (const id of currentFactoryIds) {
      if (!desiredFactoryIds.has(id)) {
        this.removeFactory(id);
      }
    }

    // Add or update factories from the snapshot
    const placements = placeFactories(snapshot.factories);

    for (const placement of placements) {
      const factory = snapshot.factories.find((f) => f.id === placement.factoryId);
      if (!factory) continue;

      if (this.factories.has(factory.id)) {
        // Update existing factory
        this.updateFactory(factory);
      } else {
        // Create new factory
        this.createFactory(factory, placement);
      }
    }
  }

  /**
   * Handle a factory selection event.
   */
  public selectFactory(factoryId: string | null): void {
    if (this.selectedFactory !== factoryId) {
      // Deselect previous
      if (this.selectedFactory && this.factories.has(this.selectedFactory)) {
        const prev = this.factories.get(this.selectedFactory)!;
        prev.group.children.forEach((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.Group) {
            // Reset outline/highlight (not implemented yet, but ready for meshes)
          }
        });
      }

      this.selectedFactory = factoryId;

      // Highlight new selection
      if (factoryId && this.factories.has(factoryId)) {
        const wf = this.factories.get(factoryId)!;
        wf.group.children.forEach((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.Group) {
            // Apply highlight (will be expanded later)
          }
        });

        // Fire event
        const event = new CustomEvent('factory-select', {
          detail: { factoryId },
        });
        this.canvas.dispatchEvent(event);
      }
    }
  }

  /**
   * Dispose all world objects and clean up.
   */
  public dispose(): void {
    for (const wf of this.factories.values()) {
      this.scene.remove(wf.group);
      disposeMeshes(wf.group);
    }
    this.factories.clear();

    if (this.hq) {
      this.scene.remove(this.hq);
      disposeMeshes(this.hq);
      this.hq = null;
    }
  }

  private updateHQ(snapshot: WorldSnapshot): void {
    // Remove old HQ if it exists
    if (this.hq) {
      this.scene.remove(this.hq);
      disposeMeshes(this.hq);
    }

    // Create new HQ
    this.hq = createHQ(snapshot.hq.usage);
    this.scene.add(this.hq);
  }

  private createFactory(
    factory: Factory,
    placement: { factoryId: string; position: { x: number; y: number; z: number } },
  ): void {
    const group = new THREE.Group();
    group.position.set(placement.position.x, placement.position.y, placement.position.z);

    // Create building mesh
    const building = createFactoryBuilding(factory.isOpen);
    group.add(building);

    // Create nameplate
    const nameplate = createNameplate(factory.name, factory.nameplate);
    group.add(nameplate);

    // Add to scene and track
    this.scene.add(group);

    this.factories.set(factory.id, {
      factory,
      group,
      building,
      nameplate,
      raycasting: true,
    });
  }

  private updateFactory(factory: Factory): void {
    const wf = this.factories.get(factory.id);
    if (!wf) return;

    // Update building if open/closed state changed
    if (wf.factory.isOpen !== factory.isOpen) {
      updateFactoryBuilding(wf.building, factory.isOpen);
    }

    // Update nameplate if state changed
    if (wf.factory.nameplate !== factory.nameplate) {
      updateNameplate(wf.nameplate, factory.name, factory.nameplate);
    }

    // Update reference
    wf.factory = factory;
  }

  private removeFactory(factoryId: string): void {
    const wf = this.factories.get(factoryId);
    if (!wf) return;

    wf.raycasting = false; // Stop raycast checks
    this.scene.remove(wf.group);
    disposeMeshes(wf.group);
    this.factories.delete(factoryId);

    // Clear selection if this was selected
    if (this.selectedFactory === factoryId) {
      this.selectedFactory = null;
    }
  }

  private setupEventListeners(): void {
    this.canvas.addEventListener('click', (e) => this.onCanvasClick(e));
    this.canvas.addEventListener('mousemove', (e) => this.onCanvasMouseMove(e));
    this.canvas.addEventListener('mouseleave', () => this.onCanvasMouseLeave());
  }

  private onCanvasClick(event: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(new THREE.Vector2(x, y), this.camera);

    const raycastObjects: THREE.Object3D[] = [];
    for (const wf of this.factories.values()) {
      if (wf.raycasting) {
        raycastObjects.push(wf.group);
      }
    }

    const intersects = this.raycaster.intersectObjects(raycastObjects, true);

    if (intersects.length > 0) {
      // Find the factory that was clicked
      for (const intersection of intersects) {
        let obj: THREE.Object3D | null = intersection.object;
        while (obj && !this.isFactoryGroup(obj)) {
          obj = obj.parent;
        }

        if (obj) {
          const factoryId = this.findFactoryIdByGroup(obj as THREE.Group);
          if (factoryId) {
            this.selectFactory(factoryId);
            return;
          }
        }
      }
    } else {
      // Clicked on empty space
      this.selectFactory(null);
    }
  }

  private onCanvasMouseMove(event: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(new THREE.Vector2(x, y), this.camera);

    const raycastObjects: THREE.Object3D[] = [];
    for (const wf of this.factories.values()) {
      if (wf.raycasting) {
        raycastObjects.push(wf.group);
      }
    }

    const intersects = this.raycaster.intersectObjects(raycastObjects, true);

    let hoveredFactory: string | null = null;

    if (intersects.length > 0) {
      for (const intersection of intersects) {
        let obj: THREE.Object3D | null = intersection.object;
        while (obj && !this.isFactoryGroup(obj)) {
          obj = obj.parent;
        }

        if (obj) {
          hoveredFactory = this.findFactoryIdByGroup(obj as THREE.Group);
          break;
        }
      }
    }

    if (hoveredFactory !== this.hoveredFactory) {
      // Clear previous hover
      if (this.hoveredFactory && this.factories.has(this.hoveredFactory)) {
        const prev = this.factories.get(this.hoveredFactory)!;
        this.setFactoryHighlight(prev, false);
      }

      this.hoveredFactory = hoveredFactory;

      // Apply new hover
      if (hoveredFactory && this.factories.has(hoveredFactory)) {
        const curr = this.factories.get(hoveredFactory)!;
        this.setFactoryHighlight(curr, true);
      }
    }
  }

  private onCanvasMouseLeave(): void {
    if (this.hoveredFactory && this.factories.has(this.hoveredFactory)) {
      const prev = this.factories.get(this.hoveredFactory)!;
      this.setFactoryHighlight(prev, false);
    }
    this.hoveredFactory = null;
  }

  private isFactoryGroup(obj: THREE.Object3D): boolean {
    return obj instanceof THREE.Group && this.findFactoryIdByGroup(obj as THREE.Group) !== null;
  }

  private findFactoryIdByGroup(group: THREE.Group): string | null {
    for (const [id, wf] of this.factories) {
      if (wf.group === group) {
        return id;
      }
    }
    return null;
  }

  private setFactoryHighlight(wf: WorldFactory, highlight: boolean): void {
    // Modulate building brightness on hover
    const scale = highlight ? 1.2 : 1 / 1.2;
    for (const child of wf.building.children) {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshLambertMaterial) {
        child.material.color.multiplyScalar(scale);
      }
    }
  }
}
