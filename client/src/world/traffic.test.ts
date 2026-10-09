import { describe, expect, it } from 'vitest';
import { FOLLOW_GAP, STOP_HOLD_MS, Traffic } from './traffic';
import type { TownCrossing } from './town';
import { makeRoute } from './visits';

const SPEED = 8;
const DT = 50;

const crossing: TownCrossing = {
  id: 'cross:h-v',
  at: { x: 0, z: 0 },
  streets: ['h', 'v'],
  stops: [
    { approach: 'north', at: { x: 0, z: -3.5 } },
    { approach: 'south', at: { x: 0, z: 3.5 } },
    { approach: 'west', at: { x: -3.5, z: 0 } },
    { approach: 'east', at: { x: 3.5, z: 0 } },
  ],
};

/** East along the h street, and south along the v street; both cross at the origin, the stop line 26.5 along. */
const east = makeRoute([{ x: -30, z: 0 }, { x: 30, z: 0 }]);
const south = makeRoute([{ x: 0, z: -30 }, { x: 0, z: 30 }]);
const STOP_LINE = 26.5;

interface Car {
  id: string;
  route: ReturnType<typeof makeRoute>;
  s: number;
}

const car = (id: string, route: Car['route'], s = 0): Car => ({ id, route, s });

/** One frame: every car in order asks the traffic how far it may go. */
function frame(traffic: Traffic, cars: Car[]): void {
  for (const c of cars) c.s += traffic.advance(c.id, c.route, c.s, SPEED * (DT / 1000), DT);
}

function run(traffic: Traffic, cars: Car[], frames: number, each?: () => void): void {
  for (let i = 0; i < frames; i++) {
    frame(traffic, cars);
    each?.();
  }
}

describe('stop signs', () => {
  it('a lone car stops at the stop line, holds, then crosses', () => {
    const traffic = new Traffic([crossing], SPEED);
    const a = car('a', east);
    for (let i = 0; i < 200 && a.s < STOP_LINE - 1e-9; i++) frame(traffic, [a]);
    expect(a.s).toBeCloseTo(STOP_LINE, 5);
    const before = a.s;
    let frames = 0;
    while (a.s === before && frames < 100) {
      frame(traffic, [a]);
      frames++;
    }
    expect(frames * DT).toBeGreaterThanOrEqual(STOP_HOLD_MS - DT);
    expect(frames * DT).toBeLessThanOrEqual(STOP_HOLD_MS + DT);
    run(traffic, [a], 100);
    expect(a.s).toBeGreaterThan(STOP_LINE + 7);
  });

  it('two cars arriving at once cross one after the other, first come first served', () => {
    const traffic = new Traffic([crossing], SPEED);
    const a = car('a', east);
    const b = car('b', south);
    const cars = [a, b];
    let aEntered = -1;
    let bEntered = -1;
    let aOut = -1;
    for (let i = 0; i < 300; i++) {
      frame(traffic, cars);
      if (aEntered < 0 && a.s > STOP_LINE + 0.01) aEntered = i;
      if (bEntered < 0 && b.s > STOP_LINE + 0.01) bEntered = i;
      if (aOut < 0 && a.s >= STOP_LINE + 7) aOut = i;
    }
    expect(aEntered).toBeGreaterThan(0);
    expect(bEntered).toBeGreaterThan(aEntered);
    // The second starts only after the first has cleared the crossing.
    expect(bEntered).toBeGreaterThanOrEqual(aOut);
  });

  it('a car waits while another is in the crossing', () => {
    const traffic = new Traffic([crossing], SPEED);
    const a = car('a', east);
    const b = car('b', south);
    // a gets through the hold first and is mid-crossing while b is held at its stop line.
    while (!(a.s > STOP_LINE + 1)) frame(traffic, [a]);
    const parked = STOP_LINE;
    b.s = parked;
    for (let i = 0; i < 40; i++) {
      frame(traffic, [a, b]);
      if (a.s < STOP_LINE + 7) expect(b.s).toBe(parked);
    }
    run(traffic, [a, b], 100);
    expect(b.s).toBeGreaterThan(parked);
  });

  it('a car does not enter when one on the other street is about to arrive', () => {
    const traffic = new Traffic([crossing], SPEED);
    const a = car('a', east, 20);
    const b = car('b', south, 6);
    let bWhenAEnters: number | null = null;
    for (let i = 0; i < 300; i++) {
      frame(traffic, [a, b]);
      if (bWhenAEnters === null && a.s > STOP_LINE + 0.01) bWhenAEnters = b.s;
    }
    // a finished its hold while b was still rolling up, so it waited until b had stopped (then went first).
    expect(bWhenAEnters).toBeCloseTo(STOP_LINE, 5);
    expect(b.s).toBeGreaterThan(STOP_LINE);
  });

  it('queued cars keep their gap', () => {
    const traffic = new Traffic([crossing], SPEED);
    const cars = [car('a', east, 12), car('b', east, 6), car('c', east, 0)];
    let closest = Infinity;
    run(traffic, cars, 400, () => {
      closest = Math.min(closest, cars[0]!.s - cars[1]!.s, cars[1]!.s - cars[2]!.s);
    });
    expect(closest).toBeGreaterThanOrEqual(FOLLOW_GAP - 1e-9);
    expect(cars[2]!.s).toBeGreaterThan(STOP_LINE);
  });

  it('a replayed timeline gives the same positions', () => {
    const replay = (): number[][] => {
      const traffic = new Traffic([crossing], SPEED);
      const cars = [car('a', east), car('b', south), car('c', east, -6)];
      const seen: number[][] = [];
      run(traffic, cars, 300, () => seen.push(cars.map((c) => c.s)));
      return seen;
    };
    expect(replay()).toEqual(replay());
  });

  it('a released driver leaves the crossing free', () => {
    const traffic = new Traffic([crossing], SPEED);
    const a = car('a', east);
    const b = car('b', south);
    while (!(a.s > STOP_LINE + 1)) frame(traffic, [a, b]);
    traffic.release('a');
    run(traffic, [b], 60);
    expect(b.s).toBeGreaterThan(STOP_LINE + 1);
  });
});
