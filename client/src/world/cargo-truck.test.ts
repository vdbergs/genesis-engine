import { describe, expect, it } from 'vitest';
import { APRON_NODE, CargoTruck } from './cargo-truck';
import { roadGraph } from './commuters';
import { placeFactories } from './layout';
import { planTown } from './town';
import { STOP_HOLD_MS, Traffic } from './traffic';
import { CAR_SPEED, WAREHOUSE_NODE } from './trips';

const plan = planTown(placeFactories(['o/f0', 'o/f1', 'o/f2']));
const graph = roadGraph(plan);

/** How far a point lies outside every street, driveway and the paved apron (<= 0 when it is on one). */
function offNetwork(p: { x: number; z: number }): number {
  const { centre, halfWidth, halfDepth } = plan.airfield.apron;
  if (Math.abs(p.x - centre.x) <= halfWidth && Math.abs(p.z - centre.z) <= halfDepth) return 0;
  const segments = [
    ...plan.streets.map((s) => ({ a: s.a, b: s.b, half: s.width / 2 })),
    ...plan.driveways.map((d) => ({ a: d.door, b: d.end, half: 2.5 })),
  ];
  return Math.min(
    ...segments.map(({ a, b, half }) => {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz)) - half;
    }),
  );
}

/** Every state of one run, stepped until the truck is home. */
function drive(truck: CargoTruck): ReturnType<CargoTruck['state']>[] {
  const seen: ReturnType<CargoTruck['state']>[] = [];
  for (let i = 0; i < 1000; i++) {
    truck.step(100);
    const s = truck.state();
    if (!s) break;
    seen.push(s);
  }
  return seen;
}

describe('the cargo truck', () => {
  it('stands at the warehouse until a flight ships', () => {
    const truck = new CargoTruck(graph);
    truck.step(1000);
    expect(truck.state()).toBeNull();
  });

  it('drives from the warehouse to the apron along the streets and back again', () => {
    const truck = new CargoTruck(graph);
    truck.ship(3);
    const seen = drive(truck);
    expect(seen.length).toBeGreaterThan(10);
    for (const s of seen) expect(offNetwork(s!), `${s!.x},${s!.z}`).toBeLessThanOrEqual(1e-6);

    const near = (p: { x: number; z: number }, q: { x: number; z: number }): boolean => Math.hypot(p.x - q.x, p.z - q.z) < 1;
    const warehouse = graph.nodes.get(WAREHOUSE_NODE)!;
    const apron = graph.nodes.get(APRON_NODE)!;
    const crossing = plan.crossings.find((c) => c.streets.includes('cargo'))!;
    const reached = seen.findIndex((s) => near(s!, apron));
    expect(reached).toBeGreaterThan(0);
    expect(seen.slice(0, reached).some((s) => near(s!, crossing.at))).toBe(true);
    expect(seen[0]!.loaded).toBe(3);
    expect(seen[seen.length - 1]!.loaded).toBe(0);
    expect(near(seen[seen.length - 1]!, warehouse)).toBe(true);
    expect(truck.state()).toBeNull();
  });

  it('runs queued flights one after another', () => {
    const truck = new CargoTruck(graph);
    truck.ship(1);
    truck.ship(2);
    const first = drive(truck);
    expect(first[0]!.loaded).toBe(1);
    const second = drive(truck);
    expect(second[0]!.loaded).toBe(2);
  });

  it('makes no trip when the apron is not on the map', () => {
    const truck = new CargoTruck(roadGraph({ roads: [] }));
    truck.ship(2);
    truck.step(100);
    expect(truck.state()).toBeNull();
  });

  it('pauses at the stop line of the cargo crossing', () => {
    const crossing = plan.crossings.find((c) => c.streets.includes('cargo'))!;
    const truck = new CargoTruck(graph);
    truck.traffic = new Traffic(plan.crossings, CAR_SPEED);
    truck.ship(1);
    const stops = crossing.stops.map((s) => s.at);
    let still = 0;
    let last: { x: number; z: number } | null = null;
    for (let i = 0; i < 4000; i++) {
      truck.step(50);
      const s = truck.state();
      if (!s) break;
      if (last && last.x === s.x && last.z === s.z && stops.some((p) => Math.hypot(p.x - s.x, p.z - s.z) < 0.1)) still++;
      last = s;
    }
    expect(still * 50).toBeGreaterThanOrEqual(STOP_HOLD_MS - 100);
  });
});
