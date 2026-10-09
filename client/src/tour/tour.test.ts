import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldStore } from '../data/store';
import { CheckBays } from '../world/check-bays';
import { ENTITY_REGISTRY, ENTITY_TYPES } from '../world/entities';
import { lineStates } from '../world/line-stage';
import { NEEDS_YOU_REASONS } from '../world/markers';
import { FlightDirector } from '../world/flights';
import {
  MECHANICS,
  MECHANIC_ENTITIES,
  NON_MECHANIC_ENTITIES,
  SCRIPTED_MERGES,
  SimClock,
  TOUR_LIMIT_MS,
  TOUR_STEPS,
  headlessReport,
  missingMechanics,
  runTour,
  type TourStep,
} from './tour';

afterEach(() => vi.restoreAllMocks());

describe('runTour', () => {
  it('records every mechanic tag, finishes clean and inside the time limit', () => {
    const error = vi.spyOn(console, 'error');
    const store = new WorldStore();
    const { simulatedMs, errors } = runTour(store, new SimClock());
    expect(errors).toEqual([]);
    expect([...store.getState().mechanics].sort()).toEqual([...MECHANICS].sort());
    expect(simulatedMs).toBeGreaterThan(0);
    expect(simulatedMs).toBeLessThan(TOUR_LIMIT_MS);
    expect(store.getState().connection).toBe('offline');
    expect(error).not.toHaveBeenCalled();
  });

  it('puts the scripted merges in the warehouse, and the flight empties it', () => {
    const store = new WorldStore();
    const clock = new SimClock();
    const seen: number[] = [];
    store.subscribe('hq', (s) => seen.push(s.warehouse));
    runTour(store, clock);
    expect(Math.max(...seen)).toBe(SCRIPTED_MERGES);
    expect(store.getState().warehouse).toBe(0);
  });

  it('leaves the plane carrying the crates that were in the warehouse before the flight', () => {
    const store = new WorldStore();
    const director = new FlightDirector();
    // The way main.ts wires it: the hq slice sets the warehouse, then the flight event loads the plane.
    store.subscribe('hq', (s) => director.setWarehouse(s.warehouse));
    // Like sendCrew: only an event newer than the last snapshot is live.
    store.subscribe('events', (s) => {
      const e = s.events[0];
      if (e?.kind === 'flight' && e.status === 'shipped' && e.timestamp > s.generatedAt)
        director.handleFlight(e.status, 0, e.items);
    });
    runTour(store, new SimClock());
    expect(director.view(100).planeCrates).toBe(12);
  });

  it('does not record a tag whose effect did not happen', () => {
    const steps: TourStep[] = TOUR_STEPS.map((s) => (s.tag === 'needs-you' ? { ...s, apply: () => undefined } : s));
    const store = new WorldStore();
    const { errors } = runTour(store, new SimClock(), steps);
    expect(store.getState().mechanics).not.toContain('needs-you');
    expect(store.getState().mechanics).toContain('work');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('needs-you');
  });
});

describe('tour scenario events', () => {
  const play = () => {
    const store = new WorldStore();
    const result = runTour(store, new SimClock());
    return { store, events: store.getState().events, ...result };
  };

  it('emits drain, bay-queue and needs-you-reason events', () => {
    const { store, events, errors } = play();
    expect(errors).toEqual([]);
    expect(store.getState().mechanics).toContain('drain');
    expect(events.some((e) => e.kind === 'drain_started')).toBe(true);
    expect(events.some((e) => e.kind === 'check_slot' && e.phase === 'queued')).toBe(true);
    expect(events.some((e) => e.kind === 'needs_you' && e.reason !== undefined)).toBe(true);
  });

  it('reaches a bay queue of at least 1', () => {
    const { events } = play();
    const bays = new CheckBays();
    let longest = 0;
    for (const e of [...events].reverse()) {
      if (e.kind !== 'check_slot') continue;
      bays.apply(e);
      longest = Math.max(longest, bays.view().queue.length);
    }
    expect(longest).toBeGreaterThanOrEqual(1);
  });

  it('carries a real reason code on the needs-you event', () => {
    const { events } = play();
    const event = events.find((e) => e.kind === 'needs_you');
    const reason = event?.kind === 'needs_you' ? event.reason : undefined;
    expect(reason).toBeDefined();
    expect(NEEDS_YOU_REASONS).toContain(reason);
    expect(reason).not.toBe('unknown');
    expect(reason).not.toBe('other');
  });

  it('gives every active line a ticket and a stage', () => {
    const store = new WorldStore();
    let active = 0;
    store.subscribe('factories', (s) => {
      const lines = lineStates(s.factories, null, []);
      for (const f of s.factories) {
        const working = f.zones.flatMap((z) => z.agents).filter((a) => a.role === 'worker' && a.activity === 'working');
        if (working.length === 0) continue;
        active++;
        expect(lines.get(f.id)?.issue).not.toBeNull();
        expect(lines.get(f.id)?.stage).not.toBeNull();
      }
    });
    runTour(store, new SimClock());
    expect(active).toBeGreaterThan(0);
  });
});

describe('headlessReport', () => {
  it('reports every mechanic ok with exit code 0', () => {
    const { code, lines } = headlessReport();
    expect(code).toBe(0);
    for (const m of MECHANICS) expect(lines).toContain(`ok      ${m}`);
    expect(lines.at(-1)).toBe('tour ok');
  });
});

describe('legend coverage', () => {
  it('has a step for every legend entry', () => {
    expect(missingMechanics(ENTITY_REGISTRY, TOUR_STEPS)).toEqual([]);
  });

  it('claims each legend entry exactly once, and only real ones', () => {
    const claimed = Object.values(MECHANIC_ENTITIES).flat();
    expect(new Set(claimed).size).toBe(claimed.length);
    for (const type of [...claimed, ...NON_MECHANIC_ENTITIES]) expect(ENTITY_TYPES).toContain(type);
    for (const type of NON_MECHANIC_ENTITIES) expect(claimed).not.toContain(type);
  });

  it('fails for a legend entry no mechanic claims', () => {
    expect(missingMechanics({ ...ENTITY_REGISTRY, 'marker.extra': {} }, TOUR_STEPS)).toEqual(['marker.extra']);
  });

  it('fails for a legend entry whose mechanic has no step', () => {
    const steps = TOUR_STEPS.filter((s) => s.tag !== 'flight');
    expect(missingMechanics(ENTITY_REGISTRY, steps).sort()).toEqual(
      [...MECHANIC_ENTITIES.flight].sort(),
    );
  });
});
