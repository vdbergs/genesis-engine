/**
 * Highlights every shown instance of one entity type with a box outline round it. The outlines
 * are an overlay of their own: no material and no `userData` of the scene's pieces is touched
 * (greybox materials are shared, so tinting one piece would tint all that use it).
 */
import * as THREE from 'three';
import type { EntityType } from './entities';

const OUTLINE_COLOR = 0xffd400;
/** Flat pieces (a road, a sign) get a box with some height to read. */
const PAD = 0.25;

const shown = (obj: THREE.Object3D): boolean => {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
};

interface Outline {
  helper: THREE.Box3Helper;
  /** Recomputes the world box; false when the piece is no longer shown. */
  measure(box: THREE.Box3): boolean;
}

const scratch = new THREE.Box3();

function boundsOf(geometry: THREE.BufferGeometry): THREE.Box3 {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  return geometry.boundingBox!;
}

/** Grow `box` by the shown meshes under `obj`, not entering objects tagged with another type. */
function growByShown(box: THREE.Box3, obj: THREE.Object3D, type: string): void {
  if (!obj.visible) return;
  const other = obj.userData.entityType as string | undefined;
  if (other && other !== type) return;
  const geometry = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
  if (geometry && (obj as THREE.Mesh).isMesh && !(obj as THREE.InstancedMesh).isInstancedMesh) {
    box.union(scratch.copy(boundsOf(geometry)).applyMatrix4(obj.matrixWorld));
  } else if ((obj as THREE.Sprite).isSprite) {
    box.union(scratch.setFromCenterAndSize(
      new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld),
      new THREE.Vector3().setFromMatrixScale(obj.matrixWorld),
    ));
  }
  for (const child of obj.children) growByShown(box, child, type);
}

export class EntityHighlighter {
  readonly group = new THREE.Group();
  private outlines: Outline[] = [];
  private current: EntityType | null = null;

  constructor(private readonly scene: THREE.Object3D) {
    this.group.name = 'entity-highlight';
  }

  /** The type being highlighted, if any. */
  get type(): EntityType | null {
    return this.current;
  }

  /** Number of outlines on show. */
  get count(): number {
    return this.outlines.length;
  }

  /** Outline every shown instance of `type`; null clears the outlines. */
  set(type: EntityType | null): void {
    this.clear();
    this.current = type;
    if (type === null) return;
    this.scene.updateWorldMatrix(true, true);
    this.scene.traverse((obj) => {
      if (obj.userData.entityType !== type || obj === this.group) return;
      const mesh = obj as THREE.InstancedMesh;
      if (mesh.isInstancedMesh) {
        for (let i = 0; i < mesh.count; i++) this.add((box) => this.instanceBox(box, mesh, i));
      } else {
        this.add((box) => {
          if (!shown(obj)) return false;
          growByShown(box, obj, type);
          return !box.isEmpty();
        });
      }
    });
    if (!this.group.parent) this.scene.add(this.group);
    this.update();
  }

  /** Follow pieces that move (cars, workers, the plane). Call each frame. */
  update(): void {
    if (this.current === null) return;
    this.scene.updateWorldMatrix(true, true);
    for (const o of this.outlines) {
      const box = o.helper.box;
      box.makeEmpty();
      o.helper.visible = o.measure(box);
      if (o.helper.visible) box.expandByScalar(PAD);
    }
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }

  private add(measure: Outline['measure']): void {
    const helper = new THREE.Box3Helper(new THREE.Box3(), OUTLINE_COLOR);
    helper.name = 'entity-highlight.box';
    (helper.material as THREE.LineBasicMaterial).depthTest = false;
    helper.renderOrder = 10;
    this.group.add(helper);
    this.outlines.push({ helper, measure });
  }

  private instanceBox(box: THREE.Box3, mesh: THREE.InstancedMesh, index: number): boolean {
    if (!shown(mesh) || index >= mesh.count) return false;
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(index, m);
    box.copy(boundsOf(mesh.geometry)).applyMatrix4(m.premultiply(mesh.matrixWorld));
    return true;
  }

  private clear(): void {
    for (const { helper } of this.outlines) {
      helper.removeFromParent();
      helper.geometry.dispose();
      (helper.material as THREE.Material).dispose();
    }
    this.outlines = [];
    this.current = null;
  }
}
