import { describe, expect, it, vi } from 'vitest';
import { quietSnapshot } from '@world/fixtures';
import type { WorldEvent } from '@world/types';
import { WorldStore as Store } from '../data/store';
import { commuterWants, roadGraph } from '../world/commuters';
import { placeFactories } from '../world/layout';
import { planTown } from '../world/town';
import type { EventHandlers } from '../data/api';
import type { BoardData } from '../data/board-api';
import type { WorldStore } from '../data/store';
import { COLUMN_LOCATIONS, boardToCommands, eventToCommands, runCommands, type SceneCommand } from './commands';
import { LiveTownSubscriber } from './live';
import { ReplayTownReader, createTownSource, parseSource, resolveSource } from './source';

const event = { type: 'agent-spawned', at: 1 } as unknown as WorldEvent;

function card(number: number) {
  return { number, title: `t${number}` } as unknown as BoardData['columns'][number]['items'][number];
}

const board = {
  columns: [
    { id: 'backlog', title: 'Backlog', items: [card(1), card(2)] },
    { id: 'in-progress', title: 'In progress', items: [card(3)] },
    { id: 'shipped', title: 'Shipped', items: [card(4)] },
  ],
  warehouse: 0,
  nextDeparture: null,
  flightMinutes: null,
  flights: [],
} as unknown as BoardData;

function harness(boardImpl: () => Promise<BoardData> = () => Promise.resolve(board)) {
  const emitted: SceneCommand[][] = [];
  const delays: number[] = [];
  const timers: Array<() => void> = [];
  const sockets: EventHandlers[] = [];
  const live = new LiveTownSubscriber({
    api: {
      connectEvents: (h) => {
        sockets.push(h);
        return () => undefined;
      },
    },
    board: { board: vi.fn(boardImpl) },
    emit: (c) => emitted.push(c),
    setTimeout: (fn, ms) => {
      delays.push(ms);
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => undefined,
  });
  const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };
  return { live, emitted, delays, timers, sockets, flush };
}

describe('live town subscriber', () => {
  it('maps a live event to the same commands as replay', async () => {
    const h = harness();
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    h.emitted.length = 0;
    h.sockets[0]!.onEvent(event);
    const replayed: SceneCommand[][] = [];
    new ReplayTownReader([event], (c) => replayed.push(c)).start();
    expect(h.emitted).toEqual(replayed);
    expect(h.emitted[0]).toEqual(eventToCommands(event));
  });

  it('places every ticket at its column location on connect', async () => {
    const h = harness();
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    const placed = h.emitted.flat();
    expect(placed).toEqual(boardToCommands(board));
    expect(placed).toHaveLength(4);
    for (const c of placed) {
      if (c.type !== 'place-ticket') throw new Error('unexpected command');
      expect(c.location).toBe(COLUMN_LOCATIONS[c.column]);
    }
  });

  it('holds events that arrive before the board until it is placed', async () => {
    const h = harness();
    h.live.start();
    h.sockets[0]!.onEvent(event);
    expect(h.emitted).toEqual([]);
    h.sockets[0]!.onOpen?.();
    await h.flush();
    expect(h.emitted.flat().map((c) => c.type)).toEqual([
      'place-ticket',
      'place-ticket',
      'place-ticket',
      'place-ticket',
      'apply-event',
    ]);
  });

  it('retries with growing delays, flags disconnected, and clears on reconnect', async () => {
    const h = harness();
    const changes: boolean[] = [];
    h.live.onChange(() => changes.push(h.live.disconnected));
    h.live.start();
    expect(h.live.disconnected).toBe(false);
    for (let i = 0; i < 7; i++) {
      h.sockets[i]!.onClose?.();
      expect(h.live.disconnected).toBe(true);
      h.timers[i]!();
    }
    expect(h.delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    h.sockets[7]!.onOpen?.();
    await h.flush();
    expect(h.live.disconnected).toBe(false);
    expect(changes).toEqual([true, false]);
    // The attempt counter restarted: the next drop waits the first delay again.
    h.sockets[7]!.onClose?.();
    expect(h.delays.at(-1)).toBe(1000);
  });

  it('schedules a single retry when both the close and a failed board load fire', async () => {
    const h = harness(() => Promise.reject(new Error('down')));
    h.live.start();
    h.sockets[0]!.onOpen?.();
    h.sockets[0]!.onClose?.();
    await h.flush();
    expect(h.delays).toEqual([1000]);
    expect(h.live.disconnected).toBe(true);
    h.timers[0]!();
    h.sockets[1]!.onClose?.();
    expect(h.delays).toEqual([1000, 2000]);
  });

  it('does not reconnect after stop', () => {
    const h = harness();
    h.live.start();
    h.live.stop();
    h.sockets[0]!.onClose?.();
    expect(h.delays).toEqual([]);
  });

  it('applies one live event to the store exactly once', async () => {
    const h = harness();
    const applyEvent = vi.fn();
    const store = { applyEvent } as unknown as WorldStore;
    const placed: unknown[] = [];
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    h.emitted.length = 0;
    h.sockets[0]!.onEvent(event);
    for (const c of h.emitted) runCommands(c, store, (p) => placed.push(p));
    expect(applyEvent).toHaveBeenCalledTimes(1);
    expect(applyEvent).toHaveBeenCalledWith(event);
    expect(placed).toEqual([]);
  });
});

describe('town source switch', () => {
  const deps = () => {
    const connectEvents = vi.fn(() => () => undefined);
    return {
      connectEvents,
      deps: {
        api: { connectEvents },
        board: { board: () => Promise.resolve(board) },
        emit: () => undefined,
        recorded: [event],
      },
    };
  };

  it('picks the live subscriber or the replay reader as configured', () => {
    expect(createTownSource('live', deps().deps)).toBeInstanceOf(LiveTownSubscriber);
    expect(createTownSource('live', deps().deps).kind).toBe('live');
    expect(createTownSource('replay', deps().deps)).toBeInstanceOf(ReplayTownReader);
    expect(createTownSource('replay', deps().deps).kind).toBe('replay');
  });

  it('replay never opens the socket', () => {
    const { connectEvents, deps: d } = deps();
    createTownSource('replay', d).start();
    expect(connectEvents).not.toHaveBeenCalled();
  });

  it('parses ?source=', () => {
    expect(parseSource('?source=live')).toBe('live');
    expect(parseSource('?source=replay')).toBe('replay');
    expect(parseSource('?source=other')).toBeNull();
    expect(parseSource('')).toBeNull();
  });

  it('resolves the source: URL over config default, else none', () => {
    expect(resolveSource('?source=replay', 'live')).toBe('replay');
    expect(resolveSource('', 'live')).toBe('live');
    expect(resolveSource('', 'bogus')).toBeNull();
    expect(resolveSource('')).toBeNull();
  });
});

describe('held tickets, live and replayed', () => {
  const factoryId = quietSnapshot.factories[0]!.id;
  const sequence: WorldEvent[] = [
    { kind: 'ticket_held', factory: factoryId, ticket: 2, blocker: 1, timestamp: 1 },
    { kind: 'ticket_held', factory: factoryId, ticket: 3, blocker: 1, timestamp: 2 },
    { kind: 'ticket_released', factory: factoryId, ticket: 2, timestamp: 3 },
  ];
  const expected = [
    [{ ticket: 2, blocker: 1 }],
    [{ ticket: 2, blocker: 1 }, { ticket: 3, blocker: 1 }],
    [{ ticket: 3, blocker: 1 }],
  ];

  it('holds and releases tickets in replay', () => {
    const store = new Store();
    store.applySnapshot(quietSnapshot);
    const seen: unknown[] = [];
    new ReplayTownReader(sequence, (commands) => {
      runCommands(commands, store);
      seen.push(store.getState().held);
    }).start();
    expect(seen).toEqual(expected);
  });

  it('holds and releases tickets live', async () => {
    const store = new Store();
    store.applySnapshot(quietSnapshot);
    const h = harness();
    const seen: unknown[] = [];
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    h.emitted.length = 0;
    for (const e of sequence) {
      h.sockets[0]!.onEvent(e);
      for (const commands of h.emitted.splice(0)) runCommands(commands, store);
      seen.push(store.getState().held);
    }
    expect(seen).toEqual(expected);
  });
});

describe('drain gate, live and replayed', () => {
  const factoryId = quietSnapshot.factories[0]!.id;
  const sequence: WorldEvent[] = [
    { kind: 'drain_started', factory: factoryId, tickets: 0, timestamp: 1 },
    { kind: 'issue_started', factory: factoryId, issue: 7, timestamp: 2 },
    { kind: 'issue_finished', factory: factoryId, issue: 7, timestamp: 3 },
    { kind: 'drain_finished', factory: factoryId, timestamp: 4 },
    { kind: 'issue_started', factory: factoryId, issue: 8, timestamp: 5 },
  ];
  const placements = placeFactories([factoryId]);
  const graph = roadGraph(planTown(placements));

  // The store after one snapshot, and a probe for the gate and the workers it lets out.
  function fresh() {
    const store = new Store();
    store.applySnapshot(quietSnapshot);
    const probe = () => {
      const s = store.getState();
      const gate = { closed: s.gateClosed, running: new Set(s.runningAtDrain) };
      return {
        gateClosed: s.gateClosed,
        commuters: commuterWants(s.factories, null, placements, graph, gate).map((w) => w.key),
      };
    };
    return { store, probe };
  }

  it('gives the same gate states and commuters as the live run', async () => {
    const replay = fresh();
    const replayed: unknown[] = [];
    new ReplayTownReader(sequence, (commands) => {
      runCommands(commands, replay.store);
      replayed.push(replay.probe());
    }).start();

    const h = harness();
    const live = fresh();
    const liveSeen: unknown[] = [];
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    h.emitted.length = 0;
    for (const e of sequence) {
      h.sockets[0]!.onEvent(e);
      for (const commands of h.emitted.splice(0)) runCommands(commands, live.store);
      liveSeen.push(live.probe());
    }

    expect(liveSeen).toEqual(replayed);
    expect(replayed).toEqual([
      { gateClosed: true, commuters: [] },
      { gateClosed: true, commuters: [] },
      { gateClosed: true, commuters: [] },
      { gateClosed: false, commuters: [] },
      { gateClosed: false, commuters: [`${factoryId}:worker-1`] },
    ]);
  });
});

describe('headroom outage, live and replayed', () => {
  const factoryId = quietSnapshot.factories[0]!.id;
  const sequence: WorldEvent[] = [
    { kind: 'headroom_outage_start', factory: factoryId, timestamp: 100 },
    { kind: 'issue_started', factory: factoryId, issue: 7, timestamp: 150 },
    { kind: 'headroom_outage_end', factory: factoryId, durationMs: 200, timestamp: 300 },
  ];

  function fresh() {
    const store = new Store();
    store.applySnapshot(quietSnapshot);
    return { store, probe: () => store.getState().headroomDownSince };
  }

  it('sets headroomDownSince on the start event and clears it on the end event, the same live and replayed', async () => {
    const replay = fresh();
    const replayed: unknown[] = [];
    new ReplayTownReader(sequence, (commands) => {
      runCommands(commands, replay.store);
      replayed.push(replay.probe());
    }).start();

    const h = harness();
    const live = fresh();
    const liveSeen: unknown[] = [];
    h.live.start();
    h.sockets[0]!.onOpen?.();
    await h.flush();
    h.emitted.length = 0;
    for (const e of sequence) {
      h.sockets[0]!.onEvent(e);
      for (const commands of h.emitted.splice(0)) runCommands(commands, live.store);
      liveSeen.push(live.probe());
    }
    expect(liveSeen).toEqual(replayed);
    expect(replayed).toEqual([100, 100, null]);
  });
});
