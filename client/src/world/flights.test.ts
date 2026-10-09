import { describe, expect, it } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { distanceToFootprint, footprintsOverlap, planTown } from './town';
import { placeFactories } from './layout';
import {
  AWAY_MS,
  CRATE_CAP,
  FLIGHT_INTERVAL_MS,
  FlightDirector,
  TAKEOFF_MS,
  TAXI_MS,
  countdownSeconds,
  crateCount,
  formatClock,
  warehouseCrateIds,
} from './flights';
import type { BoardCard, BoardData, BoardFlight } from '../data/board-api';

type FlownFlight = Extract<BoardFlight, { kind: 'flight' }>;
const card = (number: number): BoardCard => ({ number, title: `t${number}`, labels: [], column: 'shipped', updatedAt: 0, source: 'owner' });
const flight = (id: number, status: FlownFlight['status'], items: number[]): FlownFlight => ({
  kind: 'flight',
  id,
  status,
  items,
  finishedAt: null,
  message: '',
});
const boardOf = (shipped: number[], flights: BoardFlight[]): Pick<BoardData, 'columns' | 'flights'> => ({
  columns: [{ id: 'shipped', title: 'Shipped', items: shipped.map(card) }],
  flights,
});

describe('warehouse crates from the board', () => {
  it('3 Shipped with 1 already flown leaves the 2 unflown ids', () => {
    expect(warehouseCrateIds(boardOf([3, 1, 2], [flight(1, 'shipped', [2])]))).toEqual([1, 3]);
  });

  it('boarding, grounded and skipped flights do not take crates away', () => {
    const flights: BoardFlight[] = [flight(1, 'boarding', [1]), flight(2, 'grounded', [2]), { kind: 'skipped', count: 3 }];
    expect(warehouseCrateIds(boardOf([1, 2, 3], flights))).toEqual([1, 2, 3]);
    expect(warehouseCrateIds(boardOf([], []))).toEqual([]);
  });

  it('a cold start builds the same crates as replaying the history', () => {
    const board = boardOf([4, 5, 6], [flight(1, 'shipped', [1, 2, 3])]);
    const cold = new FlightDirector();
    cold.setCrates(warehouseCrateIds(board));

    // The history: tickets 1-3 ship one by one and fly, then 4-6 ship and wait.
    const replay = new FlightDirector();
    for (const f of board.flights) {
      if (f.kind !== 'flight') continue;
      replay.setWarehouse(f.items.length);
      if (f.status === 'shipped') replay.handleFlight('shipped', 0, f.items.length);
      replay.setWarehouse(0);
    }
    replay.setWarehouse(3);

    const now = 1_000_000;
    // The flight restarted the replay's countdown; the crates are what must agree.
    expect({ ...replay.view(now), countdown: null }).toEqual({ ...cold.view(now), countdown: null });
    expect(cold.crateTickets).toEqual([4, 5, 6]);
  });

  it('a stale crate set is corrected by the next snapshot', () => {
    const d = new FlightDirector();
    d.setCrates([9, 10, 11, 12]);
    d.setCrates(warehouseCrateIds(boardOf([1, 2], [])));
    expect(d.view(0).crates).toBe(2);
    expect(d.crateTickets).toEqual([1, 2]);
  });

  it('a stale set past the cap loses its overflow sign on the next snapshot', () => {
    const d = new FlightDirector();
    d.setCrates(Array.from({ length: CRATE_CAP + 4 }, (_, i) => 100 + i));
    expect(d.view(0)).toMatchObject({ crates: CRATE_CAP, overflow: 4 });
    d.setCrates(warehouseCrateIds(boardOf([], [])));
    expect(d.view(0)).toMatchObject({ crates: 0, overflow: 0 });
    expect(d.crateTickets).toEqual([]);
  });
});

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

  it('once the board sets the crates, a shipped flight takes its cargo out of them, oldest first', () => {
    const d = new FlightDirector();
    d.setCrates([7, 3, 5]);
    d.handleFlight('shipped', 1000, 2);
    expect(d.view(1000 + TAXI_MS / 2)).toMatchObject({ phase: 'taxi', crates: 1, planeCrates: 2 });
    expect(d.crateTickets).toEqual([7]);
    d.handleFlight('grounded', 2000, 1);
    expect(d.crateTickets).toEqual([7]);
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

  const T0 = 1_000_000;

  it('a skipped flight shows the skipped state and resets the countdown', () => {
    const d = new FlightDirector();
    d.handleFlight('skipped', 0, 0, T0);
    expect(d.view(10, T0 + 1000)).toMatchObject({ skipped: true, phase: 'parked', planeVisible: true });
    expect(d.countdown(T0)?.seconds).toBe(FLIGHT_INTERVAL_MS / 1000);
  });

  it('the skipped state clears at the next flight time and on the next flight event', () => {
    const d = new FlightDirector();
    d.handleFlight('skipped', 0, 0, T0);
    expect(d.view(0, T0 + FLIGHT_INTERVAL_MS - 1).skipped).toBe(true);
    expect(d.view(0, T0 + FLIGHT_INTERVAL_MS).skipped).toBe(false);
    for (const status of ['shipped', 'grounded'] as const) {
      d.handleFlight('skipped', 0, 0, T0);
      d.handleFlight(status, 0, 1, T0 + 1000);
      expect(d.view(0, T0 + 2000).skipped).toBe(false);
    }
    d.handleFlight('skipped', 0, 0, T0);
    d.handleFlight('skipped', 0, 0, T0 + 60_000);
    expect(d.view(0, T0 + FLIGHT_INTERVAL_MS + 1000).skipped).toBe(true);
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
