import { describe, expect, it } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { distanceToFootprint, footprintsOverlap, planTown } from './town';
import { placeFactories } from './layout';
import { AWAY_MS, CRATE_CAP, FlightDirector, TAKEOFF_MS, TAXI_MS, countdownSeconds, crateCount, formatClock } from './flights';

describe('crate count', () => {
  it('follows the warehouse count up to the cap, the rest goes on the sign', () => {
    expect(crateCount(0)).toEqual({ crates: 0, overflow: 0 });
    expect(crateCount(3)).toEqual({ crates: 3, overflow: 0 });
    expect(crateCount(CRATE_CAP + 5)).toEqual({ crates: CRATE_CAP, overflow: 5 });
    expect(crateCount(-2).crates).toBe(0);
  });

  it('the director shows the warehouse count', () => {
    const d = new FlightDirector();
    d.setWarehouse(3);
    expect(d.view(0)).toMatchObject({ crates: 3, overflow: 0 });
    d.setWarehouse(20);
    expect(d.view(0)).toMatchObject({ crates: CRATE_CAP, overflow: 20 - CRATE_CAP });
  });
});

describe('next-flight countdown', () => {
  const T0 = 1_000_000;

  it('is null without a departure, then counts down with the clock', () => {
    const d = new FlightDirector();
    expect(d.countdown(T0)).toBeNull();
    d.setNextDeparture(T0 + 90_000);
    d.setPending(4);
    expect(d.countdown(T0)).toEqual({ seconds: 90, pending: 4 });
    expect(d.countdown(T0 + 30_000)).toEqual({ seconds: 60, pending: 4 });
    expect(d.countdown(T0 + 200_000)?.seconds).toBe(0);
    expect(formatClock(90)).toBe('01:30');
    expect(countdownSeconds(T0 + 1, T0)).toBe(1);
  });

  it.each(['shipped', 'skipped'] as const)('resets to 30 minutes after a %s event', (status) => {
    const d = new FlightDirector();
    d.setNextDeparture(T0 + 5_000);
    d.handleFlight(status, 0, 0, T0 + 5_000);
    expect(d.countdown(T0 + 5_000)?.seconds).toBe(1800);
    expect(d.countdown(T0 + 65_000)?.seconds).toBe(1740);
  });

  it('ignores a snapshot departure that has already flown', () => {
    const d = new FlightDirector();
    d.handleFlight('shipped', 0, 0, T0);
    d.setNextDeparture(T0 - 1_000);
    expect(d.countdown(T0)?.seconds).toBe(1800);
    d.setNextDeparture(T0 + 1_795_000);
    expect(d.countdown(T0)?.seconds).toBe(1795);
  });
});

describe('flights', () => {
  it('a shipped flight loads the plane, takes off and clears the crates', () => {
    const d = new FlightDirector();
    d.setWarehouse(3);
    // As the store does: the flight empties the warehouse, then the plane loads the cargo.
    d.setWarehouse(0);
    d.handleFlight('shipped', 1000, 3);
    const taxi = d.view(1000 + TAXI_MS / 2);
    expect(taxi).toMatchObject({ phase: 'taxi', crates: 0, planeCrates: 3 });
    expect(taxi.along).toBeGreaterThan(0);
    const up = d.view(1000 + TAXI_MS + TAKEOFF_MS / 2);
    expect(up.phase).toBe('takeoff');
    expect(up.altitude).toBeGreaterThan(0);
    expect(d.view(1000 + TAXI_MS + TAKEOFF_MS + 1)).toMatchObject({ phase: 'away', planeVisible: false });
    const back = d.view(1000 + TAXI_MS + TAKEOFF_MS + AWAY_MS + 1);
    expect(back).toMatchObject({ phase: 'parked', planeCrates: 0, crates: 0, planeVisible: true });
  });

  it('a shipped flight loads its cargo count and leaves the warehouse count to setWarehouse', () => {
    const d = new FlightDirector();
    d.setWarehouse(5);
    d.handleFlight('shipped', 1000, 3);
    expect(d.view(1000 + TAXI_MS / 2)).toMatchObject({ phase: 'taxi', crates: 5, planeCrates: 3 });
    d.setWarehouse(2);
    expect(d.view(1000 + TAXI_MS / 2)).toMatchObject({ crates: 2, planeCrates: 3 });
  });

  it('a grounded flight keeps the plane and shows the sign until the next flight', () => {
    const d = new FlightDirector();
    d.setWarehouse(2);
    d.handleFlight('grounded', 0, 2);
    expect(d.view(100000)).toMatchObject({ phase: 'parked', grounded: true, crates: 2 });
    d.handleFlight('shipped', 200000, 2);
    expect(d.view(200001).grounded).toBe(false);
  });

  it('a skipped flight leaves the plane parked', () => {
    const d = new FlightDirector();
    d.setWarehouse(2);
    d.handleFlight('skipped', 0, 0);
    const parked = { phase: 'parked', grounded: false, crates: 2, planeVisible: true };
    expect(d.view(10)).toMatchObject(parked);
    expect(d.view(10 * 60_000)).toMatchObject(parked);
  });
});

describe('airfield placement', () => {
  const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `owner/repo-${i}`);

  it('never overlaps HQ, factories or roads', () => {
    for (const n of [0, 1, 4, 10, 18]) {
      const plan = planTown(placeFactories(ids(n)));
      const { warehouse, strip } = plan.airfield;
      for (const f of [warehouse, strip]) {
        expect(footprintsOverlap(f, plan.hq), `hq ${n}`).toBe(false);
        for (const o of plan.factories) {
          expect(footprintsOverlap(f, o.footprint), `factory ${n}`).toBe(false);
        }
        for (const r of plan.roads) {
          for (let t = 0; t <= 1; t += 0.02) {
            const p = { x: r.from.x + (r.to.x - r.from.x) * t, z: r.from.z + (r.to.z - r.from.z) * t };
            expect(distanceToFootprint(p, f), `road ${n}`).toBeGreaterThan(1.2);
          }
        }
      }
      expect(footprintsOverlap(warehouse, strip)).toBe(false);
    }
  });

  it('is deterministic', () => {
    const a = planTown(placeFactories(ids(4))).airfield;
    expect(planTown(placeFactories(ids(4))).airfield).toEqual(a);
    expect(busySnapshot.hq.warehouse).toBe(3);
  });
});
