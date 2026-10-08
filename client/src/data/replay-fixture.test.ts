import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { mapEventToWorldEvent } from '@world/snapshot';
import type { WorldSnapshot } from '@world/types';
import { ReplaySource, readRecording } from '../../../src/replay/index';
import { FlightDirector, crateCount } from '../world/flights';
import type { EventHandlers, WorldApi } from './api';
import { Connection } from './connection';
import { WorldStore } from './store';

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/replay/greybox-session.jsonl', import.meta.url));

/**
 * The town's warehouse after the fixture, by the store's rule: every merge adds a crate, a shipped
 * flight takes away its `items` (the issue list, which `mapEventToWorldEvent` turns into its length).
 */
function expectedFromFixture() {
  const recorded = readRecording(FIXTURE).map((r) => r.event);
  let warehouse = 0;
  let lowest = 0;
  for (const e of recorded) {
    if (e.kind === 'run_progress' && e.stage === 'merged') warehouse += 1;
    if (e.kind === 'flight' && e.status === 'shipped') warehouse -= e.items.length;
    lowest = Math.min(lowest, warehouse);
  }
  const shipped = recorded.filter((e) => e.kind === 'flight' && e.status === 'shipped').length;
  return { warehouse, lowest, shipped, first: recorded[0]?.timestamp ?? 0 };
}

describe('the greybox replay fixture into the town state', () => {
  it('leaves the warehouse crates and the plane departures matching the fixture', async () => {
    const expected = expectedFromFixture();
    // No flight carries more than the warehouse holds, so the store's clamp at 0 never applies.
    expect(expected.lowest).toBe(0);
    expect(expected.shipped).toBeGreaterThan(0);

    // The server's view before the first recorded event: an empty warehouse. Refreshes are off, so
    // the count at the end is the store's own, not a snapshot's.
    const start: WorldSnapshot = {
      ...busySnapshot,
      generatedAt: expected.first - 1,
      hq: { ...busySnapshot.hq, warehouse: 0, nextDeparture: null },
      events: [],
    };
    const socket: { handlers?: EventHandlers } = {};
    const api: WorldApi = {
      getSnapshot: () => Promise.resolve(start),
      sendCommand: () => Promise.reject(new Error('not used')),
      connectEvents: (h) => {
        socket.handlers = h;
        return () => undefined;
      },
    };

    // Wired as main.ts does: the hq slice sets the warehouse, a live flight event moves the plane.
    const store = new WorldStore();
    const director = new FlightDirector();
    let departures = 0;
    store.subscribe('hq', (s) => director.setWarehouse(s.warehouse));
    store.subscribe('events', (s) => {
      const e = s.events[0];
      if (e?.kind !== 'flight' || e.timestamp <= s.generatedAt) return;
      if (e.status === 'shipped') departures += 1;
      director.handleFlight(e.status, 0, e.items);
    });

    const connection = new Connection(api, store, { refreshMs: 0 });
    connection.start();
    socket.handlers!.onOpen?.();
    await Promise.resolve();
    expect(store.getState().connection).toBe('connected');

    // The same path as `genesis serve --replay`: the recording, mapped to world events, onto the socket.
    await new ReplaySource(readRecording(FIXTURE)).play(
      (event) => {
        const world = mapEventToWorldEvent(event);
        if (world) socket.handlers!.onEvent(world);
      },
      { sleep: async () => {} },
    );
    connection.stop();

    expect(store.getState().warehouse).toBe(expected.warehouse);
    expect(store.getState().warehouse).toBeGreaterThan(0);
    expect(departures).toBe(expected.shipped);
    expect(director.view(0).crates).toBe(crateCount(expected.warehouse).crates);
  });
});
