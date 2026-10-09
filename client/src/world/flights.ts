/**
 * The warehouse and the plane, as pure state: how many crates stand in the warehouse and on the
 * plane, and where the plane is along its strip while it taxis and takes off. No three.js in here.
 */
import type { BoardData } from '../data/board-api';

/** Crates drawn in the warehouse (and on the plane); a number sign carries the rest. */
export const CRATE_CAP = 12;
/** Taxi along the strip, lift off and climb, then the plane is away before a fresh one parks. */
export const TAXI_MS = 2000;
export const TAKEOFF_MS = 2500;
export const AWAY_MS = 3000;

/** Crates to draw for `count` tickets, and how many are left for the sign. */
export function crateCount(count: number): { crates: number; overflow: number } {
  const n = Math.max(0, Math.floor(count));
  return { crates: Math.min(n, CRATE_CAP), overflow: Math.max(0, n - CRATE_CAP) };
}

/**
 * The tickets standing in the warehouse: those in the Shipped column that no departed flight
 * carried. Sorted, so the same board always gives the same crates.
 */
export function warehouseCrateIds(board: Pick<BoardData, 'columns' | 'flights'>): number[] {
  const flown = new Set<number>();
  for (const flight of board.flights) {
    if (flight.kind === 'flight' && flight.status === 'shipped') for (const n of flight.items) flown.add(n);
  }
  const shipped = board.columns.find((c) => c.id === 'shipped')?.items ?? [];
  return [...new Set(shipped.map((c) => c.number))].filter((n) => !flown.has(n)).sort((a, b) => a - b);
}

/** The 30-minute rhythm: a flight (or a skipped one) is followed by the next after this long. */
export const FLIGHT_INTERVAL_MS = 30 * 60_000;

/** Whole seconds until `nextAt` (epoch ms), rounded up and never negative; null when no flight is scheduled. */
export function countdownSeconds(nextAt: number | null, nowMs: number): number | null {
  if (nextAt === null) return null;
  return Math.max(0, Math.ceil((nextAt - nowMs) / 1000));
}

/** Seconds as "mm:ss" (minutes keep counting past 59). */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** The airstrip countdown: seconds to the next departure and the crates it will carry. */
export interface Countdown {
  seconds: number;
  pending: number;
}

export type PlanePhase = 'parked' | 'taxi' | 'takeoff' | 'away';

export interface FlightView {
  phase: PlanePhase;
  /** Crates standing in the warehouse and the sign's number (0 when there is no overflow). */
  crates: number;
  overflow: number;
  /** Crates loaded on the plane. */
  planeCrates: number;
  /** The red sign shows on the plane until the next flight. */
  grounded: boolean;
  /** The last flight was skipped (nothing to carry); the plane stays parked until the next flight time. */
  skipped: boolean;
  /** Metres the plane has rolled from its parking spot along the strip's heading, and its height. */
  along: number;
  altitude: number;
  /** False while the plane is away. */
  planeVisible: boolean;
  /** Time to the next departure, or null when none is known. */
  countdown: Countdown | null;
}

/** How far down the strip the plane rolls before it lifts, and how far it flies before it is gone. */
const TAXI_DISTANCE = 30;
const CLIMB_DISTANCE = 120;
const CLIMB_HEIGHT = 40;

export class FlightDirector {
  private warehouse = 0;
  private planeCrates = 0;
  private grounded = false;
  /** Epoch ms when a skipped flight's marker lapses; null when the last flight was not skipped. */
  private skippedUntil: number | null = null;
  private startedAt: number | null = null;
  private nextAt: number | null = null;
  private pending = 0;
  /** Epoch ms of the last flight event; a snapshot departure at or before it is stale. */
  private lastFlightAt = -Infinity;

  /** The next departure (epoch ms) from the snapshot; one already flown is ignored. */
  setNextDeparture(at: number | null): void {
    if (at !== null && at <= this.lastFlightAt) return;
    this.nextAt = at;
  }

  /** Shipped, unflown tickets the next plane will carry. */
  setPending(count: number): void {
    this.pending = Math.max(0, Math.floor(count));
  }

  /** Seconds to the next departure and the crate count, or null when no flight is scheduled. */
  countdown(epochMs: number): Countdown | null {
    const seconds = countdownSeconds(this.nextAt, epochMs);
    return seconds === null ? null : { seconds, pending: this.pending };
  }

  /** A flight left, was grounded or was skipped: the next one is a full interval away. */
  restartCountdown(epochMs: number, intervalMs: number = FLIGHT_INTERVAL_MS): void {
    this.lastFlightAt = epochMs;
    this.nextAt = epochMs + intervalMs;
  }

  private crateIds = new Set<number>();
  /** True once the board's crates rule; false while the snapshot's count stands in. */
  private fromBoard = false;

  /** The warehouse count from the snapshot; it carries no ticket ids, so it drops the id set. */
  setWarehouse(count: number): void {
    this.crateIds.clear();
    this.fromBoard = false;
    this.warehouse = Math.max(0, Math.floor(count));
  }

  /** The tickets the board says are in the warehouse. Replaces whatever stood there before. */
  setCrates(ids: readonly number[]): void {
    this.crateIds = new Set(ids);
    this.fromBoard = true;
    this.warehouse = this.crateIds.size;
  }

  /** The ticket ids behind the crates, when the board has told us (sorted). */
  get crateTickets(): number[] {
    return [...this.crateIds].sort((a, b) => a - b);
  }

  /**
   * A flight event: shipped loads the plane with the flight's `items` and sends it off, grounded
   * keeps it on the strip. The snapshot's count comes from `setWarehouse` (the store's); once the
   * board's crates rule, the flight takes its cargo out of them, oldest tickets first, until the
   * next board read.
   */
  handleFlight(status: 'shipped' | 'grounded' | 'skipped', nowMs: number, items: number, epochMs: number = Date.now()): void {
    this.restartCountdown(epochMs);
    this.skippedUntil = status === 'skipped' ? epochMs + FLIGHT_INTERVAL_MS : null;
    if (status === 'shipped') {
      if (this.fromBoard) {
        this.crateIds = new Set(this.crateTickets.slice(Math.max(0, Math.floor(items))));
        this.warehouse = this.crateIds.size;
      }
      this.planeCrates = crateCount(items).crates;
      this.grounded = false;
      this.startedAt = nowMs;
    } else if (status === 'grounded') {
      this.grounded = true;
    }
  }

  view(nowMs: number, epochMs: number = Date.now()): FlightView {
    const { crates, overflow } = crateCount(this.warehouse);
    let phase: PlanePhase = 'parked';
    let t = 0;
    if (this.startedAt !== null) {
      t = nowMs - this.startedAt;
      if (t < TAXI_MS) phase = 'taxi';
      else if (t < TAXI_MS + TAKEOFF_MS) phase = 'takeoff';
      else if (t < TAXI_MS + TAKEOFF_MS + AWAY_MS) phase = 'away';
      else {
        this.startedAt = null;
        this.planeCrates = 0;
      }
    }
    if (this.skippedUntil !== null && epochMs >= this.skippedUntil) this.skippedUntil = null;
    let along = 0;
    let altitude = 0;
    if (phase === 'taxi') {
      along = TAXI_DISTANCE * (t / TAXI_MS) ** 2;
    } else if (phase === 'takeoff') {
      const k = (t - TAXI_MS) / TAKEOFF_MS;
      along = TAXI_DISTANCE + (CLIMB_DISTANCE - TAXI_DISTANCE) * k * k;
      altitude = CLIMB_HEIGHT * k * k;
    }
    return {
      phase,
      crates,
      overflow,
      planeCrates: phase === 'parked' ? 0 : this.planeCrates,
      grounded: this.grounded,
      skipped: this.skippedUntil !== null,
      along,
      altitude,
      planeVisible: phase !== 'away',
      countdown: this.countdown(epochMs),
    };
  }
}
