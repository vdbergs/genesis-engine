/**
 * World manager: keeps HQ and one building per factory in the scene in step
 * with world state, animates them each frame, and handles hover and click.
 *
 * Fires `select` (a CustomEvent<{ factoryId: string | null }>) whenever the
 * selection changes, including to null on deselect, for the HUD to listen to.
 */

import * as THREE from 'three';
import type { Factory, Usage, WorldEvent } from '@world/types';
import type { BoardData } from '../data/board-api';
import type { StaffMember } from '../data/staff-api';
import { lineStates, type LineState } from './line-stage';
import type { VisitState } from './visits';
import { townBounds, type Bounds } from './camera-fit';
import { commuterWants, CommuterTracker, HQ_NODE, roadGraph, routePoints, type CommuterState, type DrainGate } from './commuters';
import { CommutersMesh } from './greybox/commuter';
import { CarsMesh } from './greybox/cars';
import { Traffic } from './traffic';
import { CAR_SPEED, TripTracker } from './trips';
import { HqFlow } from './hq-flow';
import { HqFlowMesh } from './greybox/hq-flow';
import { MarkersMesh } from './greybox/markers';
import { activeMarkers, HQ_ANCHOR, type Marker } from './markers';
import { placeFactories, type FactoryPlacement } from './layout';
import { HQ_FOOTPRINT, placementsKey, planTown, wholeTownRadius, type Airfield, type TownProp } from './town';
import { townLayoutFor, workerSlotIds, type TownLayout } from '@world/town-layout';
import { buildTownDecor, type TownDecor } from './greybox/town-decor';
import { FlightDirector, type FlightView } from './flights';
import type { HeldTicket } from './held-lane';
import { cooldownMarkers, type CooldownMarker } from './cooldown';
import { CheckBays, type CheckBaysView } from './check-bays';
import { CheckBaysMesh } from './greybox/check-bays';
import { AuditRound } from './audit-round';
import { AuditRoundMesh } from './greybox/audit-round';
import { LayaDesk, type LayaDeskView } from './laya-desk';
import { LayaDeskMesh } from './greybox/laya-desk';
import { RecyclingBin } from './recycling';
import { RecyclingMesh } from './greybox/recycling';

import { QaLabMesh, testerWorking } from './greybox/qa-lab';
import { ArchiveMesh } from './greybox/archive';
import { ArchiveTruck } from './archive-trips';
import { CargoTruck } from './cargo-truck';
import { ArtRoomMesh } from './greybox/art-room';
import { ArtRoomTrips } from './art-trips';
import { CanteenMesh } from './greybox/canteen';
import { LunchTrips } from './lunch-trips';
import { busyWorkerKeys } from '../data/store';
import { buildGreyboxCountdown, buildGreyboxSkipped, buildGreyboxStrip } from './greybox/airfield';
import { buildGreyboxTruck, spinWheels, type GreyboxVehicleParts } from './greybox/figures';
import { tagEntity, type EntityType } from './entities';
import { EntityHighlighter } from './highlight';
import type { LegendInput } from './legend-counts';
import { defaultCanvas, type FactoryMesh, type CanvasFactory } from './meshes';
import {
  buildFactory,
  buildHq,
  getSlot,
  type AssetStyle,
  type BuiltAsset,
  type FactoryAsset,
  type HqAsset,
  type HqControl,
} from './assets';

export interface SelectDetail {
  factoryId: string | null;
}

/** Fired as `line` when a busy production line's sign is clicked. */
export interface LineDetail {
  issue: number;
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
  private readonly flights = new FlightDirector();
  private readonly warehouseAsset: BuiltAsset;
  private readonly planeAsset: BuiltAsset;
  /** The check slots: which checks hold a bay and which wait; drawn by the greybox town only. */
  private readonly checks = new CheckBays();
  private held: readonly HeldTicket[] = [];
  private readonly checksMesh: CheckBaysMesh | null;
  /** Laya's decisions: local and cloud-fallback counts and the last type; drawn by the greybox town only. */
  private readonly laya = new LayaDesk();
  private readonly layaMesh: LayaDeskMesh | null;
  /** Rejected proposals on their way to the recycling yard bin; drawn by the greybox town only. */
  private readonly recycling = new RecyclingBin();
  private readonly recyclingMesh: RecyclingMesh | null;
  /** The audit round: the auditor's car, the auditor and the reviewer; drawn by the greybox town only. */
  private readonly audit = new AuditRound();
  private readonly auditMesh: AuditRoundMesh | null;
  private readonly labMesh: QaLabMesh | null;
  private radiusKey = '';
  private radius = 0;
  private readonly strip = buildGreyboxStrip();
  private readonly countdownLabel = buildGreyboxCountdown();
  private readonly skippedMarker = buildGreyboxSkipped();
  private airfield: Airfield | null = null;
  private airfieldKey = '';
  private decor: TownDecor | null = null;
  private layoutBounds: Bounds | null = null;
  private hqAt: { x: number; z: number } | null = null;
  private layoutSource: ((previous: ReadonlyMap<string, number>) => Promise<TownLayout>) | null = null;
  private flightView: FlightView = this.flights.view(0);
  private latest = new Map<string, Factory>();
  private slots = new Map<string, number>();
  private placements: FactoryPlacement[] = [];
  private gate: DrainGate = { closed: false, running: new Set() };
  private board: BoardData | null = null;
  /** Tickets the owner retried while the board still lists a cooldown: no marker until the board drops it. */
  private readonly retried = new Set<number>();
  private cooldowns: CooldownMarker[] = [];
  /** Tickets the Foreman found stalled: their line's sign reads Stalled. */
  private stalled: readonly { factory: string; ticket: number }[] = [];
  /** Staff sessions at work, for the line signs' Tests stage. */
  private staffWorking: StaffMember[] = [];
  /** What each worker slot's line holds, by slot id. */
  private lineState = new Map<string, LineState>();
  private readonly highlighter: EntityHighlighter;
  private usage: Usage | null = null;
  private readonly commuters = new CommuterTracker(roadGraph({ roads: [] }));
  /** Greybox only: the painterly town has no commuters. */
  private readonly commutersMesh: CommutersMesh | null;
  private commutersKey = '';
  /** Cars carrying tickets between HQ, the factories and the warehouse; on the roads of the commuters. */
  private readonly trips = new TripTracker(roadGraph({ roads: [] }), (ticket) => this.factoryHolding(ticket));
  private readonly carsMesh: CarsMesh | null;
  /** The truck that brings archived tickets' boxes to the archive building. */
  private readonly archiveTruck = new ArchiveTruck(roadGraph({ roads: [] }));
  private readonly archiveMesh: ArchiveMesh | null;
  /** The plane's cargo truck: warehouse to apron and back along the cargo road on each shipped flight. */
  private readonly cargoTruck = new CargoTruck(roadGraph({ roads: [] }));
  private readonly cargoTruckMesh: GreyboxVehicleParts | null;
  /** Design requests walk to the art room; finished designs come back by truck. */
  readonly artTrips = new ArtRoomTrips(roadGraph({ roads: [] }));
  private readonly artMesh: ArtRoomMesh | null;
  /** Lunch break: workers whose ticket finished walk to the canteen, and back when it ends. */
  readonly lunchTrips = new LunchTrips(roadGraph({ roads: [] }));
  private readonly canteenMesh: CanteenMesh | null;
  /** Greybox only: the Gate A queue, the Gate B walkers and the cars in the lot. */
  private readonly flow = new HqFlow(roadGraph({ roads: [] }));
  private readonly flowMesh: HqFlowMesh | null;
  private boardSeen = false;
  private headroomDownSince: number | null = null;
  private restartDueCount: number | null = null;
  private clock: () => number = Date.now;
  /** Greybox only: markers for review, rescue, cleaning, needs-you and limits. */
  private readonly markersMesh: MarkersMesh | null;
  private recentEvents: WorldEvent[] = [];
  private activeMarkerList: Marker[] = [];
  private lastUpdateMs: number | null = null;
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
    private readonly style: AssetStyle = 'greybox',
    /** The town's cars, walkers, markers and labels: on for the greybox, and for the painterly web view. */
    private readonly withTown: boolean = style === 'greybox',
  ) {
    super();
    this.hqAsset = buildHq(style);
    this.highlighter = new EntityHighlighter(scene);
    tagEntity(this.hqAsset.object, 'hq');
    this.hq = this.hqAsset.mesh;
    scene.add(this.hqAsset.object);
    this.warehouseAsset = getSlot('warehouse', style)({});
    this.planeAsset = getSlot('vehicle.plane', style)({});
    tagEntity(this.warehouseAsset.object, 'warehouse');
    tagEntity(this.planeAsset.object, 'plane');
    scene.add(this.warehouseAsset.object, this.strip, this.planeAsset.object, this.countdownLabel.object, this.skippedMarker.object);
    this.commutersMesh = this.withTown ? new CommutersMesh() : null;
    if (this.commutersMesh) scene.add(this.commutersMesh.group);
    this.checksMesh = this.withTown ? new CheckBaysMesh() : null;
    if (this.checksMesh) scene.add(this.checksMesh.group);
    this.layaMesh = this.withTown ? new LayaDeskMesh() : null;
    if (this.layaMesh) scene.add(this.layaMesh.group);
    this.recyclingMesh = this.withTown ? new RecyclingMesh() : null;
    if (this.recyclingMesh) scene.add(this.recyclingMesh.group);
    this.auditMesh = this.withTown ? new AuditRoundMesh() : null;
    if (this.auditMesh) scene.add(this.auditMesh.group);
    this.labMesh = this.withTown ? new QaLabMesh() : null;
    if (this.labMesh) scene.add(this.labMesh.group);
    this.carsMesh = this.withTown ? new CarsMesh() : null;
    if (this.carsMesh) scene.add(this.carsMesh.group);
    this.archiveMesh = this.withTown ? new ArchiveMesh() : null;
    if (this.archiveMesh) scene.add(this.archiveMesh.group, this.archiveMesh.truck);
    this.cargoTruckMesh = this.withTown ? buildGreyboxTruck() : null;
    if (this.cargoTruckMesh) {
      tagEntity(this.cargoTruckMesh.object, 'warehouse');
      this.cargoTruckMesh.object.visible = false;
      scene.add(this.cargoTruckMesh.object);
    }
    this.artMesh = this.withTown ? new ArtRoomMesh() : null;
    if (this.artMesh) scene.add(this.artMesh.group, this.artMesh.truck, this.artMesh.walkers);
    this.canteenMesh = this.withTown ? new CanteenMesh() : null;
    if (this.canteenMesh) scene.add(this.canteenMesh.group, this.canteenMesh.walkers);
    this.flowMesh = this.withTown ? new HqFlowMesh() : null;
    if (this.flowMesh) scene.add(this.flowMesh.group);
    this.markersMesh = this.withTown ? new MarkersMesh() : null;
    if (this.markersMesh) scene.add(this.markersMesh.group);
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
    // One block per worker slot: a factory's building is its first, further workers get a block each (town-decor).
    const placements = placeFactories(workerSlotIds(factories), this.slots);
    this.slots = new Map(placements.map((p) => [p.factoryId, p.slot]));
    this.placements = placements;
    this.rebuildProps(placements);
    this.placeAirfield(placements);
    this.syncCommuters();
    this.syncLunch();
    this.refreshMarkers();
    for (const { factoryId, position } of placements) {
      const factory = byId.get(factoryId);
      if (!factory) continue;
      const existing = this.factories.get(factoryId)?.mesh;
      if (existing) {
        existing.setFactory(factory);
        this.approachTo(existing, factoryId, position);
        continue;
      }
      const asset = buildFactory(this.style, factory, this.createCanvas);
      const mesh = asset.mesh;
      mesh.setLunch(this.gate.closed);
      mesh.group.position.set(position.x, position.y, position.z);
      // The front (door, window) faces +z, onto the street; visitors arrive along the street path.
      this.approachTo(mesh, factoryId, position);
      // So it can be picked before the next render updates matrices.
      mesh.group.updateMatrixWorld(true);
      mesh.group.userData.factoryId = factoryId;
      this.factories.set(factoryId, asset);
      this.scene.add(asset.object);
    }
    this.syncLines();
  }

  /** The staff sessions at work: a test run shows as the Tests stage on its line's sign. */
  setStaff(working: readonly StaffMember[]): void {
    this.staffWorking = [...working];
    this.trips.setStaff(this.staffWorking);
    this.syncLines();
  }

  /** Redraw every line sign (a building's and each further slot block's) from the factories, board and staff. */
  private syncLines(): void {
    this.lineState = lineStates([...this.latest.values()], this.board, this.staffWorking, this.stalled);
    for (const [id, asset] of this.factories) asset.mesh.setLine(this.lineState.get(id) ?? null);
    for (const [id, line] of this.lineState) this.decor?.setLine(id, line);
  }

  /** The ticket on the line whose sign is under `ndc`, or null when no busy line's sign is there. */
  lineAt(ndc: THREE.Vector2): number | null {
    const signs = new Map<THREE.Object3D, string>();
    for (const [id, asset] of this.factories) {
      const sign = asset.mesh.lineSignObject;
      if (sign) signs.set(sign, id);
    }
    for (const sign of this.decor?.lineSigns ?? []) signs.set(sign, sign.name.slice('line-sign.'.length));
    this.raycaster.setFromCamera(ndc, this.camera);
    const [hit] = this.raycaster.intersectObjects([...signs.keys()], false);
    if (!hit) return null;
    const id = signs.get(hit.object) ?? '';
    // A building's line sign shares its board with the room signs: only its own plate counts.
    const building = this.factories.get(id);
    if (building && !building.mesh.isLineSignHit(hit)) return null;
    return this.lineState.get(id)?.issue ?? null;
  }

  /** Viewport pixel position of the sign of the line holding `issue`, for QA; null when none does. */
  lineScreenPosition(issue: number): { x: number; y: number } | null {
    const slot = [...this.lineState].find(([, l]) => l.issue === issue)?.[0];
    if (!slot) return null;
    let p = this.factories.get(slot)?.mesh.lineSignPosition() ?? null;
    const block = this.decor?.lineSigns.find((s) => s.name === `line-sign.${slot}`);
    if (!p && block) p = new THREE.Box3().setFromObject(block).getCenter(new THREE.Vector3());
    if (!p) return null;
    p.project(this.camera);
    if (p.z > 1) return null;
    const rect = this.dom.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  }

  /** Give a factory the street path from HQ to its door, in its own coordinates. */
  private approachTo(mesh: FactoryMesh, factoryId: string, position: { x: number; z: number }): void {
    const points = routePoints(this.trips.graph, HQ_NODE, `yard:${factoryId}`);
    if (points) mesh.setApproach(points.map((p) => ({ x: p.x - position.x, z: p.z - position.z })));
  }

  /** The local board: a worker heads back to HQ once its ticket leaves In progress. */
  setBoard(board: BoardData | null): void {
    const previous = this.board;
    this.board = board;
    this.syncCooldowns();
    if (this.carsMesh) {
      // The first board rebuilds cars that are mid-trip; later ones queue a trip per lane move.
      if (this.boardSeen) {
        this.trips.diff(previous, board);
        this.flow.diff(previous, board);
      } else if (board) {
        this.trips.restore(board, Date.now(), this.staffWorking);
        this.flow.restore(board);
      }
      this.boardSeen = this.boardSeen || board !== null;
    }
    if (this.archiveMesh) {
      if (previous) this.archiveTruck.diff(previous, board);
      else this.archiveTruck.restore(board, Date.now());
    }
    this.syncCommuters();
    this.refreshMarkers();
    this.syncLines();
  }

  /** The factory whose worker holds `ticket`, or null if none does. */
  private factoryHolding(ticket: number): string | null {
    for (const factory of this.latest.values()) {
      for (const zone of factory.zones) {
        if (zone.agents.some((a) => a.role === 'worker' && a.currentIssue === ticket)) return factory.id;
      }
    }
    return null;
  }

  /** Every worker walking between HQ and the factories, for QA. */
  get commuterStates(): CommuterState[] {
    return this.commuters.states();
  }

  /** Every car on the streets and the cargo truck when it is out, for QA. */
  get carPositions(): { id: string; x: number; z: number }[] {
    const cars = this.trips.states().map(({ ticket, x, z }) => ({ id: `car:${ticket}`, x, z }));
    const truck = this.cargoTruck.state();
    return truck ? [...cars, { id: 'cargo-truck', x: truck.x, z: truck.z }] : cars;
  }

  setUsage(usage: Usage | null): void {
    this.usage = usage;
    this.hq.setUsage(usage);
    this.refreshMarkers();
  }

  /** The markers showing now, for QA. */
  get markers(): Marker[] {
    return this.activeMarkerList;
  }

  private refreshMarkers(): void {
    this.activeMarkerList = activeMarkers({
      events: this.recentEvents,
      factories: [...this.latest.values()],
      board: this.board,
      usage: this.usage,
    });
    if (!this.markersMesh) return;
    const anchors = new Map<string, { x: number; z: number }>([[HQ_ANCHOR, this.hqAt ?? HQ_FOOTPRINT.centre]]);
    for (const p of this.placements) anchors.set(p.factoryId, p.position);
    this.markersMesh.update(this.activeMarkerList, anchors);
  }

  setProxyHealthy(healthy: boolean): void {
    this.hq.setProxyHealthy(healthy);
  }

  /** The number of tickets waiting in the warehouse. */
  setWarehouse(count: number): void {
    this.flights.setWarehouse(count);
  }

  /** The tickets the board has Shipped and not yet flown: one crate each. */
  setWarehouseCrates(ids: readonly number[]): void {
    this.flights.setCrates(ids);
  }

  /** When the next flight leaves (epoch ms) and how many shipped tickets it carries. */
  setNextFlight(nextDeparture: number | null, pendingCrates: number): void {
    this.flights.setNextDeparture(nextDeparture);
    this.flights.setPending(pendingCrates);
  }

  /** What the warehouse and plane show now, for QA. */
  get flight(): FlightView {
    return this.flightView;
  }

  /** What the check bays and their queue show now, for QA. */
  get checkBays(): CheckBaysView {
    return this.checks.view();
  }

  /** Put back the bin's count after a restart; the server sends it once, with the snapshot. */
  restoreRecyclingBin(count: number): void {
    this.recycling.restore(count);
  }

  /** How many rejected proposals the recycling yard bin holds now, for QA. */
  get recyclingCount(): number {
    return this.recycling.count;
  }

  /** What the Laya desk shows now, for QA. */
  get layaDesk(): LayaDeskView {
    return this.laya.view();
  }

  /** HQ's drain gate: closed while a drain runs, so no new worker leaves; `running` keep walking. */
  setGate(closed: boolean, running: readonly string[] = []): void {
    const same = closed === this.gate.closed && running.length === this.gate.running.size && running.every((k) => this.gate.running.has(k));
    if (same) return;
    this.gate = { closed, running: new Set(running) };
    this.hq.setGateClosed?.(closed);
    this.hq.setLunch?.(closed);
    for (const asset of this.factories.values()) asset.mesh.setLunch(closed);
    this.syncCommuters();
    this.syncLunch();
  }

  /** The lunch walkers follow the gate: workers with no ticket go to the canteen while it is closed. */
  private syncLunch(): void {
    const factories = [...this.latest.values()];
    const busy = new Set(busyWorkerKeys(factories));
    const idle = factories
      .flatMap((f) => f.zones.flatMap((z) => z.agents.filter((a) => a.role === 'worker').map((a) => `${f.id}:${a.id}`)))
      .filter((key) => !busy.has(key));
    this.lunchTrips.sync(this.gate.closed, idle);
  }

  /** Cooldown markers showing now, QA. */
  get cooldownMarkers(): readonly CooldownMarker[] {
    return this.cooldowns;
  }

  /** The owner retried `issue`: its cooldown marker goes at once, ahead of the next board read. */
  clearCooldown(issue: number): void {
    this.retried.add(issue);
    this.syncCooldowns();
  }

  /** Rebuild the cooldown markers from the board and the clock; a retry is forgotten once the board drops the cooldown. */
  private syncCooldowns(): void {
    const cooling = new Set(
      (this.board?.columns ?? []).flatMap((c) => c.items.filter((i) => i.coolingUntil !== undefined).map((i) => i.number)),
    );
    for (const issue of this.retried) if (!cooling.has(issue)) this.retried.delete(issue);
    this.cooldowns = cooldownMarkers(this.board, this.retried, this.clock());
    this.carsMesh?.setCooldowns(this.cooldowns);
  }

  /** Tickets held at HQ's gate by the file-overlap scheduler: grey cars in the waiting lane. */
  setHeld(held: readonly HeldTicket[]): void {
    this.held = held;
    this.hq.setHeld?.(held);
  }

  /** A Headroom outage (since this epoch ms; null when up): the HQ beacon shows, cloud-bound cars halt. `now` is the downtime clock. */
  setHeadroomDown(since: number | null, now: () => number = Date.now): void {
    this.headroomDownSince = since;
    this.clock = now;
    this.trips.setHalted(since !== null);
    this.hq.setHeadroomDown?.(since, now());
  }

  /** The tickets whose line is stalled: redraw the line signs. */
  setStalled(stalled: readonly { factory: string; ticket: number }[]): void {
    this.stalled = stalled;
    this.syncLines();
  }

  /** A restart is due (the number of waiting commits; null when none): the grey sign beside HQ's entrance shows. */
  setRestartDue(count: number | null): void {
    this.restartDueCount = count;
    this.hq.setRestartDue?.(count);
  }

  /** What the legend counts: the same state the town is drawn from. */
  legendInput(): LegendInput {
    return {
      gateClosed: this.gate.closed,
      roads: this.decor?.roads,
      lines: [...this.lineState.values()],
      held: this.held,
      headroomDown: this.headroomDownSince !== null,
      restartDue: this.restartDueCount !== null,
      cooldowns: this.cooldowns,
      factories: [...this.latest.values()],
      commuters: this.commuterStates,
      visits: this.visits,
      flight: this.flightView,
      usage: this.usage,
      checks: this.checks.view(),
    };
  }

  /** Outline every shown piece of `type` in the scene (the legend's hover); null clears it. */
  highlight(type: EntityType | null): void {
    this.highlighter.set(type);
  }

  /** A live world event: `compact` and `clear` send the cleaning crew to the zone; a flight moves the plane. */
  handleEvent(event: WorldEvent, nowMs: number = performance.now(), history = false): void {
    if (event.kind === 'check_slot') {
      this.checks.apply(event);
      return;
    }
    if (event.kind === 'proposal_rejected') {
      // History from a snapshot is already in the restored count; only live rejections send a figure.
      if (!history) this.recycling.apply(event, true);
      return;
    }
    if (event.kind === 'laya_decision') {
      // History from a snapshot is counted without a flash; a repeat counts nothing.
      this.laya.apply(event, !history);
      return;
    }
    if (event.kind === 'audit') {
      // The lines that are busy when the audit starts are the car's stops.
      this.audit.apply(event, [...this.lineState.keys()], !history);
      return;
    }
    // Replayed history shows no trips: only a live request or delivery walks or drives.
    if (!history) this.artTrips.apply(event);
    this.recentEvents = [...this.recentEvents, event].slice(-200);
    this.refreshMarkers();
    if (event.kind === 'flight') {
      this.flights.handleFlight(event.status, nowMs, event.items);
      if (event.status === 'shipped') this.cargoTruck.ship(event.items);
      this.updateAirfield(nowMs);
      return;
    }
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
    this.updateAirfield(timeMs);
    // A long pause (a hidden tab) should not teleport anyone.
    const dt = this.lastUpdateMs === null ? 0 : Math.min(Math.max(timeMs - this.lastUpdateMs, 0), 250);
    this.lastUpdateMs = timeMs;
    this.commuters.step(dt);
    this.commutersMesh?.update(this.commuters.states(), timeMs);
    this.checksMesh?.update(this.checks.view(), dt);
    this.layaMesh?.update(this.laya.view(), dt);
    this.recycling.step(dt);
    this.recyclingMesh?.update(this.recycling.count, this.recycling.states());
    this.audit.step(dt);
    this.auditMesh?.update(this.audit.view(), this.audit.graph, timeMs);
    this.hq.setHeadroomDown?.(this.headroomDownSince, this.clock());
    this.hq.setRestartDue?.(this.restartDueCount);
    this.trips.step(dt);
    this.syncCooldowns();
    this.carsMesh?.update(this.trips.states());
    this.labMesh?.setWorking(testerWorking(this.trips.arrivedSites()));
    if (this.archiveMesh) {
      this.archiveTruck.step(dt);
      this.archiveMesh.setCount(this.archiveTruck.count());
      this.archiveMesh.updateTruck(this.archiveTruck.state());
    }
    if (this.cargoTruckMesh) {
      this.cargoTruck.step(dt);
      const truck = this.cargoTruck.state();
      const { object, wheels } = this.cargoTruckMesh;
      object.visible = truck !== null;
      if (truck) {
        object.position.set(truck.x, 0, truck.z);
        object.rotation.y = truck.heading;
      }
      spinWheels(wheels, truck !== null, timeMs);
    }
    this.artTrips.step(dt);
    this.artMesh?.update(this.artTrips.view());
    this.lunchTrips.step(dt);
    this.canteenMesh?.update(this.lunchTrips.view());
    this.flow.arrive(this.trips.takeArrived());
    this.flow.step(dt);
    this.flowMesh?.update(this.flow, new Set(this.trips.states().map((c) => c.ticket)), timeMs);
    this.highlighter.update();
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

  /** Viewport pixel position of HQ, for QA (null when behind the camera). */
  hqScreenPosition(): { x: number; y: number } | null {
    const p = this.hqAsset.object.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 2, 0));
    p.project(this.camera);
    if (p.z > 1) return null;
    const rect = this.dom.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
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

  /** Put the warehouse, strip and parked plane where the town plan leaves room. */
  private placeAirfield(placements: readonly FactoryPlacement[]): void {
    const key = placementsKey(placements);
    if (key === this.airfieldKey) return;
    this.airfieldKey = key;
    const plan = planTown(placements);
    const { warehouse, apron, strip, park, heading } = plan.airfield;
    this.checksMesh?.place(plan.checkYard.centre.x, plan.checkYard.centre.z, plan.checkYard.yaw);
    this.layaMesh?.place(plan.layaDesk.centre.x, plan.layaDesk.centre.z, plan.layaDesk.yaw);
    const yard = plan.plots.find((p) => p.id === 'recycling-yard');
    if (yard) {
      // The road ends at the plot's front, facing HQ; the bin stands there.
      const { centre, halfDepth } = yard.footprint;
      const dist = Math.hypot(centre.x, centre.z) || 1;
      this.recyclingMesh?.place(centre.x - (centre.x / dist) * halfDepth, centre.z - (centre.z / dist) * halfDepth);
    }

    const lab = plan.plots.find((p) => p.id === 'qa-lab');
    if (lab) this.labMesh?.place(lab.footprint.centre.x, lab.footprint.centre.z, lab.footprint.yaw);
    const archive = plan.plots.find((p) => p.id === 'archive')?.footprint;
    // The plots are laid out with yaw 0; the archive's open front turns towards HQ.
    if (archive) this.archiveMesh?.place(archive.centre.x, archive.centre.z, Math.atan2(-archive.centre.x, -archive.centre.z));
    const art = plan.plots.find((p) => p.id === 'art-room')?.footprint;
    if (art) this.artMesh?.place(art.centre.x, art.centre.z, Math.atan2(-art.centre.x, -art.centre.z));
    const canteen = plan.plots.find((p) => p.id === 'canteen')?.footprint;
    if (canteen) this.canteenMesh?.place(canteen.centre.x, canteen.centre.z, Math.atan2(-canteen.centre.x, -canteen.centre.z));
    this.airfield = { warehouse, apron, strip, park, heading };
    this.warehouseAsset.object.position.set(warehouse.centre.x, 0, warehouse.centre.z);
    this.warehouseAsset.object.rotation.y = warehouse.yaw;
    this.strip.position.set(strip.centre.x, 0, strip.centre.z);
    this.strip.rotation.y = strip.yaw;
    this.rebuildDecor(placements);
    this.updateAirfield(performance.now());
  }

  /** Greybox labels and the warehouse and airstrip roads, redrawn when the layout changes. */
  private rebuildDecor(placements: readonly FactoryPlacement[]): void {
    if (!this.withTown) return;
    this.showLayout(townLayoutFor(placements));
    if (!this.layoutSource) return;
    // The server's layout for the same sticky slots is the shared source; draw it once it answers,
    // if the town hasn't moved on and it has the same factories (demo padding is client-only).
    const key = this.airfieldKey;
    const ids = placements.map((p) => p.factoryId).sort().join('|');
    this.layoutSource(new Map(this.slots)).then(
      (layout) => {
        const served = layout.buildings.filter((b) => b.type === 'factory').map((b) => b.id).sort().join('|');
        if (this.airfieldKey === key && served === ids) this.showLayout(layout);
      },
      () => undefined, // No server (fixture mode): the local layout stays.
    );
  }

  private showLayout(layout: TownLayout): void {
    if (this.decor) {
      this.scene.remove(this.decor.group);
      this.decor.dispose();
    }
    this.layoutBounds = townBounds(layout);
    const hq = layout.buildings.find((b) => b.type === 'hq');
    this.hqAt = hq ?{ x: hq.position.x, z: hq.position.z } : null;
    if (hq) {
      // The HQ props, name plate, signs and highlight are children of this object, so they move with it.
      this.hqAsset.object.position.set(hq.position.x, 0, hq.position.z);
      this.hqAsset.object.rotation.y = hq.yaw;
      this.hqAsset.object.updateMatrixWorld(true);
    }
    this.decor = buildTownDecor(layout, new Set(this.latest.keys()));
    this.scene.add(this.decor.group);
    for (const [id, line] of this.lineState) this.decor.setLine(id, line);
    this.refreshMarkers();
  }

  /** Where the greybox town's layout comes from when a server answers (GET /api/town-layout). */
  setLayoutSource(source: ((previous: ReadonlyMap<string, number>) => Promise<TownLayout>) | null): void {
    this.layoutSource = source;
  }

  /** The labels, extra roads and worker slot blocks the greybox town shows, for QA. */
  get townDecor(): { labels: string[]; roads: number; slots: number } {
    return { labels: this.decor?.labels ?? [], roads: this.decor?.roads ?? 0, slots: this.decor?.slots ?? 0 };
  }

  private updateAirfield(timeMs: number): void {
    const view = this.flights.view(timeMs);
    this.flightView = view;
    this.warehouseAsset.update?.(view, timeMs);
    this.planeAsset.update?.(view, timeMs);
    const plane = this.planeAsset.object;
    plane.visible = view.planeVisible;
    this.countdownLabel.set(view.countdown);
    this.skippedMarker.set(view.skipped);
    if (!this.airfield) return;
    const { park, heading, strip } = this.airfield;
    this.countdownLabel.object.position.set(strip.centre.x, 6, strip.centre.z);
    this.skippedMarker.object.position.set(strip.centre.x, 9, strip.centre.z);
    plane.position.set(park.x + heading.x * view.along, view.altitude, park.z + heading.z * view.along);
    plane.rotation.set(-0.3 * Math.min(1, view.altitude / 10), strip.yaw, 0, 'YXZ');
  }

  /** Workers for the active build sessions, on roads rebuilt when a slot changes. */
  private syncCommuters(): void {
    if (!this.commutersMesh) return;
    const key = this.placements
      .map((p) => `${p.factoryId}:${p.slot}`)
      .sort()
      .join('|');
    if (key !== this.commutersKey) {
      this.commutersKey = key;
      const plan = planTown(this.placements);
      this.commuters.graph = roadGraph(plan);
      this.trips.graph = roadGraph(plan);
      this.recycling.graph = this.trips.graph;
      this.archiveTruck.graph = this.trips.graph;
      this.cargoTruck.graph = this.trips.graph;
      const traffic = new Traffic(plan.crossings, CAR_SPEED);
      this.trips.traffic = traffic;
      this.cargoTruck.traffic = traffic;
      this.artTrips.graph = this.trips.graph;
      this.lunchTrips.graph = this.trips.graph;
      this.flow.graph = this.trips.graph;
      this.audit.graph = this.trips.graph;
      this.flow.setLotSpaces(plan.lot.spaces);
    }
    const wants = commuterWants([...this.latest.values()], this.board, this.placements, this.commuters.graph, this.gate);
    this.commuters.sync(wants);
    this.commutersMesh.update(this.commuters.states());
  }

  /** Greybox street furniture: lamps along the roads and trees round the town, rebuilt when a slot changes. */
  private rebuildProps(placements: readonly FactoryPlacement[]): void {
    if (!this.withTown) return;
    const key = placementsKey(placements);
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
      }
    };
    build('prop.lamp', plan.lamps);
    build('prop.tree', plan.trees);
  }

  /** The ground rectangle that holds the greybox town's buildings and streets, or null before it is drawn. */
  get townBoundsRect(): Bounds | null {
    return this.layoutBounds;
  }

  /** The centre of HQ in the greybox town's layout, or null before it is drawn: where the phone starts. */
  get hqCentre(): { x: number; z: number } | null {
    return this.hqAt;
  }

  /** Radius of the circle round HQ that holds the whole town (outlying sites too), for camera framing. */
  get townRadius(): number {
    const placements = placeFactories([...this.slots.keys()], this.slots);
    const key = placementsKey(placements);
    if (this.radiusKey !== key) {
      this.radiusKey = key;
      this.radius = wholeTownRadius(planTown(placements), placements);
    }
    return this.radius;
  }

  dispose(): void {
    this.detach();
    this.layoutSource = null;
    this.airfieldKey = 'disposed'; // A layout still in flight finds the town gone and is dropped.
    this.highlighter.dispose();
    for (const asset of this.props) {
      this.scene.remove(asset.object);
      asset.dispose();
    }
    this.props = [];
    this.commutersMesh?.dispose();
    this.carsMesh?.dispose();
    this.flowMesh?.dispose();
    this.checksMesh?.dispose();
    this.layaMesh?.dispose();
    this.recyclingMesh?.dispose();
    this.auditMesh?.dispose();
    this.labMesh?.dispose();
    this.archiveMesh?.dispose();
    if (this.cargoTruckMesh) this.scene.remove(this.cargoTruckMesh.object);
    this.artMesh?.dispose();
    this.canteenMesh?.dispose();
    if (this.markersMesh) {
      this.scene.remove(this.markersMesh.group);
      this.markersMesh.dispose();
    }
    for (const id of [...this.factories.keys()]) this.remove(id);
    if (this.decor) {
      this.scene.remove(this.decor.group);
      this.decor.dispose();
      this.decor = null;
    }
    this.scene.remove(this.hqAsset.object, this.strip);
    this.warehouseAsset.dispose();
    this.planeAsset.dispose();
    this.countdownLabel.dispose();
    this.skippedMarker.dispose();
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
      const ndc = this.toNdc(e);
      const issue = this.lineAt(ndc);
      if (issue !== null) {
        this.dispatchEvent(new CustomEvent<LineDetail>('line', { detail: { issue } }));
        return;
      }
      this.select(this.factoryAt(ndc));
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
