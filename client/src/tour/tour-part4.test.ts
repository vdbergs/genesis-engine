import { describe, expect, it } from 'vitest';
import { BOARD_COLUMN_IDS, type BoardData } from '../data/board-api';
import { WorldStore, type WorldState } from '../data/store';
import { cooldownMarkers } from '../world/cooldown';
import { lineStates } from '../world/line-stage';
import { activeMarkers } from '../world/markers';
import { tourBoard } from './board';
import {
  HEADROOM_DOWN_AT,
  MECHANICS,
  SimClock,
  TOUR_FACTORY,
  TOUR_LENGTH_MS,
  TOUR_LIMIT_MS,
  TOUR_STEPS,
  runTour,
  type TourStep,
} from './tour';

const NEW_MECHANICS = ['restart-due', 'owner-review', 'cooldown', 'stalled'];

const emptyBoard = (): BoardData => ({
  columns: BOARD_COLUMN_IDS.map((id) => ({ id, title: id, items: [] })),
  warehouse: 0,
  nextDeparture: null,
  flightMinutes: null,
  flights: [],
});

describe('tour Part 4: restart-due, review request, cooldown and stalled', () => {
  it('emits the restart-due, review-request, cooldown and stalled events in order', () => {
    const store = new WorldStore();
    const pending: boolean[] = [];
    let dueAt = -1;
    store.subscribe('hq', (s) => {
      pending.push(s.pendingChanges?.due === true);
      if (dueAt < 0 && s.pendingChanges?.due === true) dueAt = s.events.length;
    });
    expect(runTour(store, new SimClock()).errors).toEqual([]);
    const state = store.getState();
    expect(state.mechanics.filter((m) => NEW_MECHANICS.includes(m))).toEqual([
      'restart-due',
      'owner-review',
      'cooldown',
      'stalled',
    ]);
    expect(pending).toContain(true);
    // Events are newest first; read them oldest first.
    const events = [...state.events].reverse();
    const review = events.findIndex((e) => e.kind === 'needs_you' && e.reason === 'owner-review');
    const failed = events.findIndex((e) => e.kind === 'issue_finished' && e.issue === 63);
    const stalled = events.findIndex((e) => e.kind === 'line_stalled');
    const resumed = events.findIndex((e) => e.kind === 'line_resumed');
    expect(review).toBeGreaterThanOrEqual(0);
    // No event marks restart-due, so its order is checked through state.
    // Restart-due shows before the review request: fewer events had happened when it first turned on.
    expect(dueAt).toBeGreaterThanOrEqual(0);
    expect(dueAt).toBeLessThanOrEqual(review);
    expect(failed).toBeGreaterThan(review);
    expect(stalled).toBeGreaterThan(failed);
    expect(resumed).toBeGreaterThan(stalled);
  });

  it('has the matching marker in the town state at each of the new steps', () => {
    let stalledCalls = 0;
    const asserts: Record<string, (s: WorldState) => void> = {
      'restart-due': (s) => expect(s.pendingChanges?.due).toBe(true),
      'owner-review': (s) =>
        expect(
          activeMarkers({
            events: [...s.events].reverse(),
            factories: s.factories,
            board: tourBoard(s, emptyBoard()),
            usage: s.usage,
          }).some((m) => m.kind === 'needs-you' && m.reason === 'owner-review'),
        ).toBe(true),
      cooldown: (s) =>
        expect(cooldownMarkers(tourBoard(s, emptyBoard(), 0), new Set(), 0)).toEqual([{ issue: 63, minutesLeft: 30 }]),
      // The stalled tag covers two steps: the stall, then the resume.
      stalled: (s) => {
        stalledCalls += 1;
        const stalled = lineStates(s.factories, null, [], s.stalled).get(TOUR_FACTORY)?.stalled;
        if (stalledCalls === 1) expect(stalled).toBe(true);
        else expect(s.stalled).toEqual([]);
      },
    };
    const ran = new Set<string>();
    const steps: TourStep[] = TOUR_STEPS.map((step) => {
      const tag = step.tag;
      const assert = tag ? asserts[tag] : undefined;
      if (!tag || !assert) return step;
      return {
        ...step,
        apply: (store, now) => {
          step.apply(store, now);
          assert(store.getState());
          ran.add(tag);
        },
      };
    });
    expect(runTour(new WorldStore(), new SimClock(), steps).errors).toEqual([]);
    expect([...ran].sort()).toEqual([...NEW_MECHANICS].sort());
  });

  it('keeps every step of Parts 1 to 3', () => {
    const original = MECHANICS.filter((m) => !NEW_MECHANICS.includes(m));
    expect(original.length).toBeGreaterThanOrEqual(17);
    for (const m of original) {
      expect(MECHANICS).toContain(m);
      expect(TOUR_STEPS.some((s) => s.tag === m)).toBe(true);
    }
    expect(TOUR_STEPS.some((s) => s.at === HEADROOM_DOWN_AT && s.tag === 'headroom')).toBe(true);
    const store = new WorldStore();
    expect(runTour(store, new SimClock()).errors).toEqual([]);
    expect(store.getState().mechanics).toEqual(expect.arrayContaining(original));
    expect(TOUR_LENGTH_MS).toBeLessThan(TOUR_LIMIT_MS);
  });
});
