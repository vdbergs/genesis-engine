/**
 * World manager: keeps HQ and one building per factory in the scene in step
 * with world state, animates them each frame, and handles hover and click.
 *
 * Fires `select` (a CustomEvent<{ factoryId: string | null }>) whenever the
 * selection changes, including to null on deselect, for the HUD to listen to.
 */

import * as THREE from 'three';
import type { Factory, Usage, WorldEvent } from '@world/types';
import type { VisitState } from './visits';
import { placeFactories, type FactoryPlacement } from './layout';
import { planTown, townRadius, type TownProp } from './town';
import { defaultCanvas, type FactoryMesh, type CanvasFactory } from './meshes';
import {
  buildFactory,
  buildHq,
  DEFAULT_STYLE,
  getSlot,
  loadAsset,
  type AssetStyle,
  type BuiltAsset,
  type FactoryAsset,
  type HqAsset,
  type HqControl,
} from './assets';

export interface SelectDetail {
  factoryId: string | null;
}

/** A click that moved further than this (in px) was an orbit drag, not a pick. */
const CLICK_SLOP = 5;

export class WorldManager extends EventTarget {
  readonly hq: HqControl;
  private readonly hqAsset: HqAsset;
  /** One asset per building: the only place a building is held, so add and remove stay in step. */
  private readonly factories = new Map<string, FactoryAsset>();
  private props: BuiltAsset[] = [];
  private propsKey = '';
  private latest = new Map<string, Factory>();
  private slots = new Map<string, number>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly plateWorld = new THREE.Vector3();
  private selected: string | null = null;
  private hovered: string | null = null;
  private downAt: { x: number; y: number } | null = null;
  private readonly detach: () => void;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly dom: HTMLElement,
    private readonly createCanvas: CanvasFactory = defaultCanvas,
    private readonly style: AssetStyle = DEFAULT_STYLE,
  ) {
    super();
    this.hqAsset = buildHq(style);
    this.hq = this.hqAsset.mesh;
    scene.add(this.hqAsset.object);
    this.detach = this.listen();
  }

  /** Add, update and remove buildings so they match `factories`. */
  sync(factories: readonly Factory[]): void {
    this.hq.setFactories(factories);
    const byId = new Map(factories.map((f) => [f.id, f]));
    this.latest = byId;
    for (const id of [...this.factories.keys()]) {
      if (!byId.has(id)) this.remove(id);
    }
    const placements = placeFactories([...byId.keys()], this.slots);
    this.slots = new Map(placements.map((p) => [p.factoryId, p.slot]));
    this.rebuildProps(placements);
    for (const { factoryId, position } of placements) {
      const factory = byId.get(factoryId)!;
      const existing = this.factories.get(factoryId)?.mesh;
      if (existing) {
        existing.setFactory(factory);
        existing.setHqDistance(Math.hypot(position.x, position.z));
        continue;
      }
      const asset = buildFactory(this.style, factory, this.createCanvas);
      const mesh = asset.mesh;
      mesh.group.position.set(position.x, position.y, position.z);
      // The road to HQ is as long as the slot is far from it.
      mesh.setHqDistance(Math.hypot(position.x, position.z));
      // Face the front (door, window) towards HQ.
      mesh.group.lookAt(0, 0, 0);
      // So it can be picked before the next render updates matrices.
      mesh.group.updateMatrixWorld(true);
      mesh.group.userData.factoryId = factoryId;
      this.factories.set(factoryId, asset);
      this.scene.add(asset.object);
    }
  }

  setUsage(usage: Usage | null): void {
    this.hq.setUsage(usage);
  }

  setProxyHealthy(healthy: boolean): void {
    this.hq.setProxyHealthy(healthy);
  }

  /** A live world event: `compact` and `clear` send the cleaning crew to the zone. */
  handleEvent(event: WorldEvent): void {
    if (event.kind !== 'compact' && event.kind !== 'clear') return;
    this.factories.get(event.factory)?.mesh.handleEvent(event);
  }

  /** A `usage_alert` arrived: ring the CEO's phone. */
  alert(): void {
    this.hq.ringPhone();
  }

  /** Per-frame animation: Needs-you pulse, gauge needle, nameplate size. Call from the render loop. */
  update(timeMs: number): void {
    this.hqAsset.update([...this.latest.values()], timeMs);
    for (const [id, { mesh, update }] of this.factories) {
      update(this.latest.get(id), timeMs);
      mesh.setPlateDistance(
        this.camera.position.distanceTo(mesh.nameplate.getWorldPosition(this.plateWorld)),
      );
    }
  }

  /** Every rescue and crew visitor in the world, for QA. */
  get visits(): (VisitState & { factory: string })[] {
    return [...this.factories].flatMap(([factory, { mesh }]) =>
      mesh.visitStates.map((s) => ({ ...s, factory })),
    );
  }

  /** Cleaning crew pawns tidying zones, and the most clutter any zone shows, for QA. */
  get tidying(): { crew: number; clutter: number } {
    let crew = 0;
    let clutter = 0;
    for (const { mesh } of this.factories.values()) {
      for (const zone of mesh.zoneMeshes.values()) {
        crew += zone.crewCount;
        clutter = Math.max(clutter, zone.clutterShown);
      }
    }
    return { crew, clutter };
  }

  get factoryIds(): string[] {
    return [...this.factories.keys()];
  }

  factory(id: string): FactoryMesh | undefined {
    return this.factories.get(id)?.mesh;
  }

  get selectedId(): string | null {
    return this.selected;
  }

  get hoveredId(): string | null {
    return this.hovered;
  }

  /** The factory under a point in normalised device coordinates, if any. */
  factoryAt(ndc: THREE.Vector2): string | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(
      [...this.factories.values()].map((a) => a.object),
      true,
    );
    for (const hit of hits) {
      for (let obj: THREE.Object3D | null = hit.object; obj; obj = obj.parent) {
        const id = obj.userData.factoryId as string | undefined;
        if (id && this.factories.has(id)) return id;
      }
    }
    return null;
  }

  /** Viewport pixel position of a building's middle, or null if unknown or behind the camera. */
  screenPosition(id: string): { x: number; y: number } | null {
    const asset = this.factories.get(id);
    if (!asset) return null;
    const p = asset.object.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 2, 0));
    p.project(this.camera);
    if (p.z > 1) return null;
    const rect = this.dom.getBoundingClientRect();
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
    };
  }

  select(id: string | null): void {
    const next = id && this.factories.has(id) ? id : null;
    if (next === this.selected) return;
    this.selected = next;
    this.refreshHighlights();
    this.dispatchEvent(new CustomEvent<SelectDetail>('select', { detail: { factoryId: next } }));
  }

  hover(id: string | null): void {
    const next = id && this.factories.has(id) ? id : null;
    if (next === this.hovered) return;
    this.hovered = next;
    this.refreshHighlights();
    this.dom.style.cursor = next ? 'pointer' : '';
  }

  /** Greybox street furniture: lamps along the roads and trees round the town, rebuilt when a slot changes. */
  private rebuildProps(placements: readonly FactoryPlacement[]): void {
    if (this.style !== 'greybox') return;
    const key = placements
      .map((p) => `${p.factoryId}:${p.slot}`)
      .sort()
      .join('|');
    if (key === this.propsKey) return;
    this.propsKey = key;
    for (const asset of this.props) {
      this.scene.remove(asset.object);
      asset.dispose();
    }
    this.props = [];
    const plan = planTown(placements);
    const build = (slot: 'prop.tree' | 'prop.lamp', items: readonly TownProp[]): void => {
      for (const item of items) {
        const asset = getSlot(slot, this.style)({});
        asset.object.name = `${slot}.${item.name}`;
        asset.object.position.set(item.x, 0, item.z);
        this.scene.add(asset.object);
        this.props.push(asset);
        this.upgradeProp(slot, asset);
      }
    };
    build('prop.lamp', plan.lamps);
    build('prop.tree', plan.trees);
  }

  /** Swaps a prop's greybox for its painterly asset once loaded; the greybox stays when none exists. */
  private upgradeProp(slot: 'prop.tree' | 'prop.lamp', asset: BuiltAsset): void {
    const greybox = asset.object;
    void loadAsset(slot, greybox).then(({ mesh }) => {
      if (mesh === greybox || !this.props.includes(asset)) return;
      mesh.position.copy(greybox.position);
      mesh.name = greybox.name;
      this.scene.remove(greybox);
      asset.dispose();
      this.scene.add(mesh);
      asset.object = mesh;
      // The painterly clone shares the loader's cached geometry and materials, so it owns nothing to free.
      asset.dispose = () => {};
    });
  }

  /** Radius of the circle round HQ that holds every factory, for camera framing. */
  get townRadius(): number {
    return townRadius(placeFactories([...this.factories.keys()], this.slots));
  }

  dispose(): void {
    this.detach();
    for (const asset of this.props) {
      this.scene.remove(asset.object);
      asset.dispose();
    }
    this.props = [];
    for (const id of [...this.factories.keys()]) this.remove(id);
    this.scene.remove(this.hqAsset.object);
    this.hqAsset.dispose();
  }

  private remove(id: string): void {
    const asset = this.factories.get(id);
    if (!asset) return;
    this.scene.remove(asset.object);
    asset.dispose();
    this.factories.delete(id);
    if (this.hovered === id) this.hover(null);
    if (this.selected === id) this.select(null);
  }

  private refreshHighlights(): void {
    for (const [id, { mesh }] of this.factories) {
      mesh.setHighlight(id === this.hovered, id === this.selected);
    }
  }

  private toNdc(event: MouseEvent): THREE.Vector2 {
    const rect = this.dom.getBoundingClientRect();
    return this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  private listen(): () => void {
    const onDown = (e: PointerEvent): void => {
      this.downAt = { x: e.clientX, y: e.clientY };
    };
    const onClick = (e: MouseEvent): void => {
      const down = this.downAt;
      this.downAt = null;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
      this.select(this.factoryAt(this.toNdc(e)));
    };
    const onMove = (e: PointerEvent): void => this.hover(this.factoryAt(this.toNdc(e)));
    const onLeave = (): void => this.hover(null);
    this.dom.addEventListener('pointerdown', onDown);
    this.dom.addEventListener('click', onClick);
    this.dom.addEventListener('pointermove', onMove);
    this.dom.addEventListener('pointerleave', onLeave);
    return () => {
      this.dom.removeEventListener('pointerdown', onDown);
      this.dom.removeEventListener('click', onClick);
      this.dom.removeEventListener('pointermove', onMove);
      this.dom.removeEventListener('pointerleave', onLeave);
    };
  }
}
