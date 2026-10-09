/**
 * Greybox audit round: the auditor's car, the auditor and the performance reviewer as plain blocks,
 * and a busy marker (an amber block) over each office while its part runs.
 */
import * as THREE from 'three';
import type { AuditRoundView, AuditSpot } from '../audit-round';
import type { RoadGraph } from '../commuters';
import { tagEntity } from '../entities';
import { greyboxMaterials as M } from './palette';
import { geo, piece } from './shapes';

const MARKER_HEIGHT = 9;

export class AuditRoundMesh {
  readonly group = new THREE.Group();
  // The car and the figures are a car and workers in the legend; the busy markers belong to the offices.
  private readonly car = tagEntity(piece('audit.car', geo.box, M.furniture, [1.6, 1, 3], [0, 0.6, 0]), 'car');
  private readonly auditor = tagEntity(piece('audit.auditor', geo.cylinder, M.furniture, [0.6, 1.8, 0.6], [0, 0.9, 0]), 'worker');
  private readonly reviewer = tagEntity(piece('audit.reviewer', geo.cylinder, M.gaugeGreen, [0.6, 1.8, 0.6], [0, 0.9, 0]), 'worker');
  private readonly auditorMarker = tagEntity(piece('audit.auditor-busy', geo.box, M.gaugeAmber, [1, 1, 1], [0, MARKER_HEIGHT, 0]), 'review-office');
  private readonly reviewMarker = tagEntity(piece('audit.review-busy', geo.box, M.gaugeAmber, [1, 1, 1], [0, MARKER_HEIGHT, 0]), 'review-office');
  private readonly cars = new THREE.Group();
  private readonly auditors = new THREE.Group();
  private readonly reviewers = new THREE.Group();

  constructor() {
    this.group.name = 'audit-round';
    this.cars.add(this.car);
    this.auditors.add(this.auditor);
    this.reviewers.add(this.reviewer);
    this.group.add(this.cars, this.auditors, this.reviewers, this.auditorMarker, this.reviewMarker);
  }

  update(view: AuditRoundView, graph: RoadGraph, time: number): void {
    this.place(this.cars, view.car);
    this.place(this.auditors, view.auditor);
    this.place(this.reviewers, view.reviewer);
    this.mark(this.auditorMarker, view.auditorOfficeBusy, graph.nodes.get('yard:auditors-office'), time);
    this.mark(this.reviewMarker, view.reviewOfficeBusy, graph.nodes.get('yard:performance-review-office'), time);
  }

  private place(group: THREE.Group, spot: AuditSpot | null): void {
    group.visible = spot !== null;
    if (!spot) return;
    group.position.set(spot.x, 0, spot.z);
    group.rotation.y = spot.heading;
  }

  private mark(marker: THREE.Mesh, busy: boolean, at: { x: number; z: number } | undefined, time: number): void {
    marker.visible = busy && at !== undefined;
    if (!marker.visible || !at) return;
    marker.position.set(at.x, MARKER_HEIGHT + Math.sin(time / 300) * 0.3, at.z);
  }

  dispose(): void {
    this.group.removeFromParent();
  }
}
