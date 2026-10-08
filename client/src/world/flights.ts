/**
 * The warehouse and the plane, as pure state: how many crates stand in the warehouse and on the
 * plane, and where the plane is along its strip while it taxis and takes off. No three.js in here.
 */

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
  /** Metres the plane has rolled from its parking spot along the strip's heading, and its height. */
  along: number;
  altitude: number;
  /** False while the plane is away. */
  planeVisible: boolean;
}

/** How far down the strip the plane rolls before it lifts, and how far it flies before it is gone. */
const TAXI_DISTANCE = 30;
const CLIMB_DISTANCE = 120;
const CLIMB_HEIGHT = 40;

export class FlightDirector {
  private warehouse = 0;
  private planeCrates = 0;
  private grounded = false;
  private startedAt: number | null = null;

  /** The warehouse count from the snapshot. */
  setWarehouse(count: number): void {
    this.warehouse = Math.max(0, Math.floor(count));
  }

  /**
   * A flight event: shipped loads the plane with the flight's `items` and sends it off, grounded
   * keeps it on the strip. The warehouse count comes only from `setWarehouse` (the store's).
   */
  handleFlight(status: 'shipped' | 'grounded' | 'skipped', nowMs: number, items: number): void {
    if (status === 'shipped') {
      this.planeCrates = crateCount(items).crates;
      this.grounded = false;
      this.startedAt = nowMs;
    } else if (status === 'grounded') {
      this.grounded = true;
    }
  }

  view(nowMs: number): FlightView {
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
      along,
      altitude,
      planeVisible: phase !== 'away',
    };
  }
}
