import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ENTITY_REGISTRY, ENTITY_TYPES, type EntityType } from './entities';
import { CHECK_QUEUE_CAP } from './check-bays';
import { HELD_LANE_CAP } from './held-lane';
import { legendCounts } from './legend-counts';
import { seededTown } from './legend-fixture';

/** How many pieces of `type` the scene shows, counted from the scene itself. */
function shown(scene: THREE.Scene, type: EntityType): number {
  let n = 0;
  scene.traverse((obj) => {
    if (obj.userData.entityType !== type) return;
    for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (!o.visible) return;
    n += (obj as THREE.InstancedMesh).isInstancedMesh ? (obj as THREE.InstancedMesh).count : 1;
  });
  return n;
}

describe('legendCounts', () => {
  it('matches the seeded town state', () => {
    const { world } = seededTown(15);
    expect(legendCounts(world.legendInput())).toEqual({
      hq: 1,
      factory: 4,
      road: 25,
      car: 2,
      worker: 3,
      agent: 4,
      warehouse: 1,
      crate: 12,
      airstrip: 1,
      plane: 1,
      'review-crate': 3,
      'qa-lab': 1,
      archive: 1,
      'art-room': 1,
      canteen: 1,
      'marker.needs-you': 2,
      'marker.fuel-limit': 1,
      'marker.warehouse-overflow': 1,
      'marker.plane-grounded': 0,
      'marker.flight-skipped': 0,
      'marker.countdown': 0,
      'marker.needs-you.unknown': 0,
      'marker.needs-you.rounds-exhausted': 0,
      'marker.needs-you.approval': 0,
      'marker.needs-you.conflict': 0,
      'marker.needs-you.drift': 0,
      'marker.needs-you.owner-review': 0,
      'check-bay': 3,
      'check-queue': 2,
      'marker.drain-gate': 0,
      'marker.round-badge': 0,
      'marker.round-warning': 0,
      'laya-desk': 1,
      'laya-desk.local': 1,
      'laya-desk.fallback': 1,
      'recycling-yard': 1,
      'marker.held': 1,
      'marker.headroom-down': 0,
      'marker.restart-due': 0,
      'marker.cooldown': 0,
      'marker.stalled': 0,
    });
  });

  it('lists the Headroom down marker, counted only during an outage', () => {
    const { world } = seededTown();
    expect(ENTITY_REGISTRY['marker.headroom-down'].name).toBe('Headroom down');
    expect(legendCounts(world.legendInput())['marker.headroom-down']).toBe(0);
    world.setHeadroomDown(1000, () => 5000);
    expect(legendCounts(world.legendInput())['marker.headroom-down']).toBe(1);
    world.setHeadroomDown(null);
    expect(legendCounts(world.legendInput())['marker.headroom-down']).toBe(0);
  });

  it('lists the Restart due sign, counted only while a restart is due', () => {
    const { world } = seededTown();
    expect(ENTITY_REGISTRY['marker.restart-due'].name).toBe('Restart due sign');
    expect(legendCounts(world.legendInput())['marker.restart-due']).toBe(0);
    world.setRestartDue(2);
    expect(legendCounts(world.legendInput())['marker.restart-due']).toBe(1);
    world.setRestartDue(null);
    expect(legendCounts(world.legendInput())['marker.restart-due']).toBe(0);
  });

  it('counts the drain gate only while it is closed', () => {
    const { world } = seededTown();
    world.setGate(true, []);
    expect(legendCounts(world.legendInput())['marker.drain-gate']).toBe(1);
    world.setGate(false);
    expect(legendCounts(world.legendInput())['marker.drain-gate']).toBe(0);
  });

  it('counts the held tickets, up to the cars drawn', () => {
    const { world } = seededTown();
    world.setHeld([]);
    expect(legendCounts(world.legendInput())['marker.held']).toBe(0);
    world.setHeld(Array.from({ length: 9 }, (_, i) => ({ ticket: i + 1, blocker: 100 })));
    expect(legendCounts(world.legendInput())['marker.held']).toBe(HELD_LANE_CAP);
  });

  it('counts the queued checks, up to the cars drawn', () => {
    const { world } = seededTown();
    for (let id = 10; id < 20; id++) world.handleEvent({ kind: 'check_slot', phase: 'queued', id, timestamp: id });
    expect(legendCounts(world.legendInput())['check-queue']).toBe(CHECK_QUEUE_CAP);
  });

  it("has entries for 'check bay' and 'check queue'", () => {
    const names = ENTITY_TYPES.map((t) => ENTITY_REGISTRY[t].name.toLowerCase());
    expect(names).toContain('check bay');
    expect(names).toContain('check queue');
  });

  it('counts the countdown label once a departure is known', () => {
    const { world } = seededTown();
    world.setNextFlight(Date.now() + 60_000, 2);
    world.update(2000);
    expect(legendCounts(world.legendInput())['marker.countdown']).toBe(1);
  });

  it('counts the skipped marker after a skipped flight, until the next flight event', () => {
    const { scene, world } = seededTown();
    world.update(1000);
    expect(shown(scene, 'marker.flight-skipped')).toBe(0);
    world.handleEvent({ kind: 'flight', factory: 'owner/repo', flight: 1, status: 'skipped', items: 0, timestamp: 1 });
    world.update(2000);
    expect(world.flight).toMatchObject({ skipped: true, phase: 'parked' });
    expect(legendCounts(world.legendInput())['marker.flight-skipped']).toBe(1);
    expect(shown(scene, 'marker.flight-skipped')).toBe(1);
    world.handleEvent({ kind: 'flight', factory: 'owner/repo', flight: 2, status: 'shipped', items: 1, timestamp: 2 });
    world.update(3000);
    expect(world.flight.skipped).toBe(false);
    expect(shown(scene, 'marker.flight-skipped')).toBe(0);
  });

  it('counts the warehouse crates and hides the overflow sign when everything fits', () => {
    const counts = legendCounts(seededTown(5).world.legendInput());
    expect(counts.crate).toBe(5);
    expect(counts['marker.warehouse-overflow']).toBe(0);
  });

  it('counts no fuel limit ring without usage and no needs-you marker when none waits', () => {
    const { world } = seededTown();
    world.setUsage(null);
    world.sync(world.legendInput().factories.map((f) => ({ ...f, nameplate: 'normal' as const })));
    const counts = legendCounts(world.legendInput());
    expect(counts['marker.fuel-limit']).toBe(0);
    expect(counts['marker.needs-you']).toBe(0);
  });

  it.each([5, 15])('equals what the scene shows (warehouse %i)', (warehouse) => {
    const { scene, world } = seededTown(warehouse);
    const counts = legendCounts(world.legendInput());
    for (const type of ENTITY_TYPES) expect({ type, shown: shown(scene, type) }).toEqual({ type, shown: counts[type] });
  });
});
