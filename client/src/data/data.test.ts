import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { WorldEvent, WorldSnapshot } from '@world/types';
import { ServerApi, parseEventMessage, type SocketLike } from './api';
import { BACKOFF_MAX_MS, Connection, POLL_MS, REFRESH_MS, backoffDelay } from './connection';
import { FixturePlayer } from './fixture';
import { resolveServer, startWorldData } from './index';
import { WorldStore, busyWorkerKeys } from './store';
import { FlightDirector } from '../world/flights';

const BUSY = 'owner/busy-repo';
const T = 1_000_000;

function busyStore(): WorldStore {
  const store = new WorldStore();
  store.applySnapshot(busySnapshot);
  return store;
}

const busy = (store: WorldStore) => store.getState().factories.find((f) => f.id === BUSY)!;
const agents = (store: WorldStore) => busy(store).zones.flatMap((z) => z.agents);

describe('WorldStore', () => {
  it('applies a snapshot', () => {
    const store = busyStore();
    const s = store.getState();
    expect(s.ready).toBe(true);
    expect(s.factories).toBe(busySnapshot.factories);
    expect(s.usage).toBe(busySnapshot.hq.usage);
    expect(s.events).toHaveLength(busySnapshot.events.length);
  });

  it('puts every event at the head of the feed, capped', () => {
    const store = busyStore();
    for (let i = 0; i < 250; i++) {
      store.applyEvent({
        kind: 'verdict',
        factory: BUSY,
        issue: i,
        role: 'critic',
        pass: true,
        timestamp: i,
      });
    }
    expect(store.getState().events).toHaveLength(200);
    expect(store.getState().events[0]).toMatchObject({ issue: 249 });
  });

  it('issue_started gives the issue to an idle worker; issue_finished frees it', () => {
    const store = busyStore();
    // The busy fixture's worker is on #42; free it so there is an idle one.
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp: T });
    const idleWorkers = agents(store).filter(
      (a) => a.role === 'worker' && a.currentIssue === null,
    ).length;
    store.applyEvent({ kind: 'issue_started', factory: BUSY, issue: 99, timestamp: T });
    const taken = agents(store).filter((a) => a.currentIssue === 99);
    expect(idleWorkers).toBeGreaterThan(0);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ role: 'worker', activity: 'working' });
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 99, timestamp: T });
    expect(agents(store).some((a) => a.currentIssue === 99)).toBe(false);
  });

  it('a worker round summary sets the line round; a new ticket or a finished one resets it', () => {
    const store = busyStore();
    const worker = () => agents(store).find((a) => a.id === 'worker-1')!;
    const round = (n: number) =>
      store.applyEvent({ kind: 'summary', factory: BUSY, agentId: 'worker-1', issue: 42, text: `Worker round ${n}`, round: n, timestamp: T });
    round(1);
    expect(worker().round).toBe(1);
    round(2);
    expect(worker().round).toBe(2);
    // A summary without a round leaves it alone.
    store.applyEvent({ kind: 'summary', factory: BUSY, agentId: 'worker-1', issue: 42, text: 'Opened PR', timestamp: T });
    expect(worker().round).toBe(2);
    // Another ticket landing on the line starts without the old round.
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp: T });
    expect(worker().round).toBeUndefined();
    store.applyEvent({ kind: 'issue_started', factory: BUSY, issue: 99, timestamp: T });
    expect(worker().round).toBeUndefined();
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 99, timestamp: T });
    // A late round summary leaves a stale round on the idle worker; the next ticket clears it.
    round(3);
    expect(worker().round).toBe(3);
    store.applyEvent({ kind: 'issue_started', factory: BUSY, issue: 100, timestamp: T });
    const taker = agents(store).filter((a) => a.currentIssue === 100);
    expect(taker).toHaveLength(1);
    expect(taker[0].round).toBeUndefined();
  });

  it('a summary event updates that agent summary and joins the feed', () => {
    const store = busyStore();
    const before = busy(store);
    store.applyEvent({
      kind: 'summary',
      factory: BUSY,
      agentId: 'reviewer-1',
      issue: 41,
      text: 'Writing up the rejection.',
      timestamp: T,
    });
    expect(agents(store).find((a) => a.id === 'reviewer-1')?.summary).toEqual({
      text: 'Writing up the rejection.',
      updatedAt: T,
    });
    expect(agents(store).find((a) => a.id === 'worker-1')?.summary).toEqual(
      before.zones[0]!.agents[0]!.summary,
    );
    expect(store.getState().events[0]?.kind).toBe('summary');
  });

  it('compact and clear change the agent on that issue', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'compact', factory: BUSY, issue: 42, reason: 'x', timestamp: T });
    expect(agents(store).find((a) => a.currentIssue === 42)?.activity).toBe('compacting');
    store.applyEvent({ kind: 'clear', factory: BUSY, issue: 42, timestamp: T });
    expect(agents(store).find((a) => a.currentIssue === 42)).toMatchObject({
      activity: 'working',
      contextFill: 0,
    });
  });

  it('needs_you sets the nameplate; issue_finished clears it', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp: T });
    expect(busy(store).nameplate).toBe('needs-you');
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 39, timestamp: T });
    expect(busy(store).nameplate).toBe('normal');
  });

  it('a snapshot replaces the warehouse count rather than adding to it', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 1, timestamp: T });
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 2, timestamp: T });
    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, warehouse: 5 } });
    expect(store.getState().warehouse).toBe(5);
  });

  describe('the warehouse', () => {
    const withWarehouse = (count: number): WorldStore => {
      const store = new WorldStore();
      store.applySnapshot({ ...busySnapshot, generatedAt: 0, hq: { ...busySnapshot.hq, warehouse: count } });
      return store;
    };
    const flight = (status: 'shipped' | 'grounded' | 'skipped', items: number): WorldEvent => ({
      kind: 'flight',
      factory: BUSY,
      flight: 1,
      status,
      items,
      timestamp: T,
    });

    it('a merge adds one crate', () => {
      const store = withWarehouse(2);
      store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 1, timestamp: T });
      expect(store.getState().warehouse).toBe(3);
    });

    it("a shipped flight takes its items out, never below zero; grounded and skipped don't", () => {
      const store = withWarehouse(5);
      store.applyEvent(flight('grounded', 3));
      store.applyEvent(flight('skipped', 0));
      expect(store.getState().warehouse).toBe(5);
      store.applyEvent(flight('shipped', 3));
      expect(store.getState().warehouse).toBe(2);
      store.applyEvent(flight('shipped', 4));
      expect(store.getState().warehouse).toBe(0);
    });

    it("a refresh sets the server's count, so a merge is not counted twice", () => {
      const store = withWarehouse(2);
      store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 1, timestamp: T });
      store.refreshSnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, warehouse: 3 } });
      expect(store.getState().warehouse).toBe(3);
      store.refreshSnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, warehouse: 2 } });
      expect(store.getState().warehouse).toBe(2);
    });

    it('the plane loads the cargo and the warehouse empties whichever slice is subscribed first', () => {
      for (const hqFirst of [true, false]) {
        const store = withWarehouse(4);
        const director = new FlightDirector();
        director.setWarehouse(4);
        const hq = () => store.subscribe('hq', (s) => director.setWarehouse(s.warehouse));
        const events = () =>
          store.subscribe('events', (s) => {
            const e = s.events[0];
            if (e?.kind === 'flight') director.handleFlight(e.status, 0, e.items);
          });
        if (hqFirst) {
          hq();
          events();
        } else {
          events();
          hq();
        }
        store.applyEvent(flight('shipped', 4));
        expect(director.view(1), `hq first: ${hqFirst}`).toMatchObject({ planeCrates: 4, crates: 0 });
      }
    });
  });

  it('factory_closed / factory_opened toggle isOpen', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'factory_closed', factory: BUSY, reason: 'ceo', timestamp: T });
    expect(busy(store).isOpen).toBe(false);
    store.applyEvent({ kind: 'factory_opened', factory: BUSY, timestamp: T });
    expect(busy(store).isOpen).toBe(true);
  });

  it('limit_reached pauses the factory and flags awaitingCEO; reopening clears both', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'limit_reached', factory: BUSY, timestamp: T });
    expect(busy(store)).toMatchObject({ isOpen: false, nameplate: 'paused-awaiting-CEO' });
    expect(store.getState().usage).toMatchObject({ awaitingCEO: true, alertLevel: 'red' });
    store.applyEvent({ kind: 'factory_opened', factory: BUSY, timestamp: T });
    expect(busy(store).nameplate).toBe('normal');
    expect(store.getState().usage?.awaitingCEO).toBe(false);
  });

  it('usage_alert sets the alert level and proxy_down flags the proxy', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'usage_alert', level: 'red', message: 'm', timestamp: T });
    expect(store.getState().usage?.alertLevel).toBe('red');
    store.applyEvent({ kind: 'proxy_down', message: 'm', timestamp: T });
    expect(store.getState().proxyHealthy).toBe(false);
  });

  it('tells hq subscribers when the proxy goes down and comes back with a snapshot', () => {
    const store = busyStore();
    const seen: boolean[] = [];
    store.subscribe('hq', (s) => seen.push(s.proxyHealthy));
    store.applyEvent({ kind: 'proxy_down', message: 'm', timestamp: T });
    store.applyEvent({
      kind: 'verdict',
      factory: BUSY,
      issue: 1,
      role: 'reviewer',
      pass: true,
      timestamp: T,
    });
    store.applySnapshot(busySnapshot);
    expect(seen).toEqual([false, true]);
  });

  it('closes the gate on drain_started, remembering the workers already out, and reopens it on drain_finished', () => {
    const store = busyStore();
    const out = busyWorkerKeys(store.getState().factories);
    expect(out.length).toBeGreaterThan(0);
    expect(store.getState().gateClosed).toBe(false);
    const seen: boolean[] = [];
    store.subscribe('hq', (s) => seen.push(s.gateClosed));
    store.applyEvent({ kind: 'drain_started', factory: BUSY, tickets: out.length, timestamp: T });
    expect(store.getState().gateClosed).toBe(true);
    expect(store.getState().runningAtDrain).toEqual(out);
    store.applyEvent({ kind: 'drain_finished', factory: BUSY, timestamp: T + 1 });
    expect(store.getState().gateClosed).toBe(false);
    expect(store.getState().runningAtDrain).toEqual([]);
    expect(seen).toEqual([true, false]);
  });

  it('shows a stalled marker on line_stalled and clears it on line_resumed or when the ticket finishes', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'line_stalled', factory: BUSY, agentId: 'worker-1', ticket: 7, timestamp: T });
    store.applyEvent({ kind: 'line_stalled', factory: BUSY, agentId: 'worker-1', ticket: 7, timestamp: T + 1 });
    store.applyEvent({ kind: 'line_stalled', factory: BUSY, agentId: 'worker-2', ticket: 8, timestamp: T + 2 });
    expect(store.getState().stalled).toEqual([{ factory: BUSY, ticket: 7 }, { factory: BUSY, ticket: 8 }]);
    store.applyEvent({ kind: 'line_resumed', factory: BUSY, agentId: 'worker-1', ticket: 7, timestamp: T + 3 });
    expect(store.getState().stalled).toEqual([{ factory: BUSY, ticket: 8 }]);
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 8, timestamp: T + 4 });
    expect(store.getState().stalled).toEqual([]);
  });

  it('holds a ticket on ticket_held, replacing its blocker, and drops it on ticket_released', () => {
    const store = busyStore();
    store.applyEvent({ kind: 'ticket_held', factory: BUSY, ticket: 7, blocker: 3, timestamp: T });
    store.applyEvent({ kind: 'ticket_held', factory: BUSY, ticket: 8, blocker: 3, timestamp: T + 1 });
    store.applyEvent({ kind: 'ticket_held', factory: BUSY, ticket: 7, blocker: 4, timestamp: T + 2 });
    expect(store.getState().held).toEqual([{ ticket: 7, blocker: 4 }, { ticket: 8, blocker: 3 }]);
    store.applyEvent({ kind: 'ticket_released', factory: BUSY, ticket: 7, timestamp: T + 3 });
    expect(store.getState().held).toEqual([{ ticket: 8, blocker: 3 }]);
  });

  it('sets headroomDownSince on headroom_outage_start and clears it on headroom_outage_end', () => {
    const store = busyStore();
    expect(store.getState().headroomDownSince).toBeNull();
    const seen: (number | null)[] = [];
    store.subscribe('hq', (s) => seen.push(s.headroomDownSince));
    store.applyEvent({ kind: 'headroom_outage_start', factory: BUSY, timestamp: T });
    expect(store.getState().headroomDownSince).toBe(T);
    store.applyEvent({ kind: 'headroom_outage_end', factory: BUSY, durationMs: 5, timestamp: T + 5 });
    expect(store.getState().headroomDownSince).toBeNull();
    expect(seen).toEqual([T, null]);
  });

  it('closes the gate from a snapshot taken mid-drain, and opens it when the drain is gone', () => {
    const store = new WorldStore();
    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, draining: { tickets: 2 } } });
    expect(store.getState().gateClosed).toBe(true);
    expect(store.getState().runningAtDrain).toEqual(busyWorkerKeys(busySnapshot.factories));
    store.applySnapshot(busySnapshot);
    expect(store.getState().gateClosed).toBe(false);
    expect(store.getState().runningAtDrain).toEqual([]);
  });

  it('escalation and verdict only feed the log', () => {
    const store = busyStore();
    const before = store.getState().factories;
    store.applyEvent({
      kind: 'escalation',
      factory: BUSY,
      issue: 1,
      rung: 2,
      reason: 'r',
      timestamp: T,
    });
    store.applyEvent({
      kind: 'verdict',
      factory: BUSY,
      issue: 1,
      role: 'reviewer',
      pass: false,
      timestamp: T,
    });
    expect(store.getState().factories).toBe(before);
  });

  it('ignores events for unknown factories', () => {
    const store = busyStore();
    expect(() =>
      store.applyEvent({ kind: 'needs_you', factory: 'nope', issue: 1, timestamp: T }),
    ).not.toThrow();
  });

  it('notifies a slice listener only when its slice changes', () => {
    const store = busyStore();
    const usage = vi.fn();
    const factories = vi.fn();
    const all = vi.fn();
    const off = store.subscribe('usage', usage);
    store.subscribe('factories', factories);
    store.subscribe(null, all);
    store.applyEvent({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp: T });
    expect(factories).toHaveBeenCalledTimes(1);
    expect(usage).not.toHaveBeenCalled();
    store.applyEvent({ kind: 'usage_alert', level: 'amber', message: 'm', timestamp: T });
    expect(usage).toHaveBeenCalledTimes(1);
    off();
    store.applyEvent({ kind: 'usage_alert', level: 'red', message: 'm', timestamp: T });
    expect(usage).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledTimes(3);
  });
});

class FakeSocket implements SocketLike {
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  closed = false;
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  send(event: WorldEvent) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  drop() {
    this.onclose?.({});
  }
}

describe('WorldStore.refreshSnapshot', () => {
  it('passes on only the slices that changed, and leaves the events and their clock alone', () => {
    const store = new WorldStore();
    store.applySnapshot({ ...busySnapshot, generatedAt: 5000 });
    store.applyEvent({ kind: 'factory_opened', factory: 'live', timestamp: 6000 });
    const before = store.getState();
    const fired: string[] = [];
    for (const slice of ['factories', 'usage', 'events', 'proposals', 'hq'] as const) store.subscribe(slice, () => fired.push(slice));

    store.refreshSnapshot(JSON.parse(JSON.stringify({ ...busySnapshot, generatedAt: 9000 })));
    expect(fired).toEqual([]);
    expect(store.getState()).toBe(before);

    const proposal = { id: 'p1', title: 'New work', why: 'Because', buildCount: 0, build: [], acceptance: [] };
    store.refreshSnapshot({ ...busySnapshot, generatedAt: 9000, proposals: [proposal] });
    expect(fired).toEqual(['proposals']);
    expect(store.getState().proposals).toEqual([proposal]);
    expect(store.getState().factories).toBe(before.factories);
    expect(store.getState().events).toBe(before.events);
    expect(store.getState().generatedAt).toBe(5000);
  });
});

describe('Connection', () => {
  let sockets: FakeSocket[];
  let snapshots: WorldSnapshot[];
  let snapshotFails: boolean;
  let fetches: number;
  let store: WorldStore;
  let conn: Connection;

  const makeApi = () =>
    new ServerApi({
      baseUrl: 'http://127.0.0.1:8790',
      socket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      fetch: (async () => {
        fetches++;
        return snapshotFails
          ? new Response('no', { status: 503 })
          : new Response(JSON.stringify(snapshots.shift() ?? quietSnapshot));
      }) as typeof fetch,
    });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const last = () => sockets[sockets.length - 1]!;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    snapshots = [];
    snapshotFails = false;
    fetches = 0;
    store = new WorldStore();
    conn = new Connection(makeApi(), store);
  });
  afterEach(() => {
    conn.stop();
    vi.useRealTimers();
  });

  it('backs off 1 s, 2 s, 4 s ... capped at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(backoffDelay)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it('is reconnecting until the snapshot is applied, then connected', async () => {
    conn.start();
    expect(store.getState().connection).toBe('reconnecting');
    last().open();
    await flush();
    expect(store.getState()).toMatchObject({
      connection: 'connected',
      source: 'server',
      ready: true,
    });
  });

  it('applies live events once synced, and buffered ones newer than the snapshot', async () => {
    snapshots.push({ ...busySnapshot, generatedAt: 5000 });
    conn.start();
    last().open();
    last().send({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp: 4000 }); // already in the snapshot
    last().send({ kind: 'factory_closed', factory: BUSY, reason: 'ceo', timestamp: 6000 });
    await flush();
    expect(busy(store).isOpen).toBe(false);
    expect(busy(store).nameplate).not.toBe('needs-you');
    last().send({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp: 7000 });
    expect(busy(store).nameplate).toBe('needs-you');
  });

  it('reconnects with growing backoff and resyncs from a fresh snapshot', async () => {
    conn.start();
    last().open();
    await flush();
    last().drop();
    expect(store.getState().connection).toBe('reconnecting');
    expect(sockets).toHaveLength(1);

    // First retry after 1 s; it fails, so the next wait is 2 s.
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    last().drop();
    await vi.advanceTimersByTimeAsync(1999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);

    // This one succeeds, with state that changed while we were away.
    snapshots.push({ ...limitReachedSnapshot });
    last().open();
    await flush();
    expect(store.getState().connection).toBe('connected');
    expect(store.getState().factories).toEqual(limitReachedSnapshot.factories);

    // Backoff restarts at 1 s after a good sync.
    last().drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(4);
  });

  it('retries when the snapshot request fails, and caps the wait at 30 s', async () => {
    snapshotFails = true;
    conn.start();
    last().open();
    await flush();
    expect(store.getState().connection).toBe('reconnecting');
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
      last().open();
      await flush();
    }
    const count = sockets.length;
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS - 1);
    expect(sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(count + 1);
  });

  it('does not retry after stop()', async () => {
    conn.start();
    last().open();
    await flush();
    conn.stop();
    expect(last().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it('polls the snapshot while the socket is down and stops once it reconnects', async () => {
    conn = new Connection(makeApi(), store, { refreshMs: 0 });
    conn.start();
    last().open();
    await flush();
    expect(fetches).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetches).toBe(1);

    last().drop();
    snapshots.push({ ...busySnapshot, generatedAt: 9000 });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetches).toBeGreaterThan(1);
    expect(store.getState().factories.length).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets.length).toBeGreaterThan(1);
    last().open();
    await flush();
    expect(store.getState().connection).toBe('connected');
    const settled = fetches;
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetches).toBe(settled);
  });

  it('re-reads the snapshot every few seconds while connected, so new proposals show without a page refresh', async () => {
    conn.start();
    last().open();
    await flush();
    expect(fetches).toBe(1);
    expect(store.getState().proposals).toEqual([]);
    const proposal = { id: 'p1', title: 'Greybox: a scripted tour', why: 'Sign-off', buildCount: 1, build: ['Script it'], acceptance: ['It plays'] };
    snapshots.push({ ...quietSnapshot, proposals: [proposal] });

    await vi.advanceTimersByTimeAsync(REFRESH_MS);

    expect(fetches).toBe(2);
    expect(store.getState().proposals).toEqual([proposal]);
    expect(store.getState().connection).toBe('connected');
  });

  it('stops re-reading when the socket drops, and skips while the page is hidden', async () => {
    let hidden = false;
    conn = new Connection(makeApi(), store, { visible: () => !hidden });
    conn.start();
    last().open();
    await flush();
    hidden = true;
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 3);
    expect(fetches).toBe(1);
    hidden = false;
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(fetches).toBe(2);
  });

  it('reports an initial failure instead of retrying when asked to', async () => {
    const onInitialFailure = vi.fn();
    const c = new Connection(makeApi(), store, { onInitialFailure });
    c.start();
    last().drop();
    expect(onInitialFailure).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });
});

describe('ServerApi', () => {
  it('posts commands as JSON and returns the typed result', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, events: [] })));
    const api = new ServerApi({ fetch: fetchMock as unknown as typeof fetch });
    const result = await api.sendCommand({ type: 'factory.close', factoryId: BUSY });
    expect(result).toEqual({ ok: true, events: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8790/api/commands',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ type: 'factory.close', factoryId: BUSY }),
      }),
    );
  });

  it('parses bare and enveloped events and drops junk', () => {
    const event = { kind: 'proxy_down', message: 'm', timestamp: 1 };
    expect(parseEventMessage(JSON.stringify(event))).toEqual(event);
    expect(parseEventMessage(JSON.stringify({ event }))).toEqual(event);
    expect(parseEventMessage('not json')).toBeNull();
    expect(parseEventMessage('{"x":1}')).toBeNull();
  });

  it('only accepts loopback servers', () => {
    expect(resolveServer('http://localhost:9000')).toBe('http://localhost:9000');
    expect(resolveServer('http://evil.example')).toBe('http://127.0.0.1:8790');
    expect(resolveServer(null)).toBe('http://127.0.0.1:8790');
  });

  it('uses the page origin when served by genesis serve (LAN gateway)', () => {
    expect(resolveServer(null, 'http://192.168.1.102:8791')).toBe('http://192.168.1.102:8791');
    expect(resolveServer('http://evil.example', 'http://192.168.1.102:8791')).toBe(
      'http://127.0.0.1:8790',
    );
  });

  it('uses the routes genesis serve exposes', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(busySnapshot)));
    const urls: string[] = [];
    const api = new ServerApi({
      fetch: fetchMock as unknown as typeof fetch,
      socket: (url) => {
        urls.push(url);
        return {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          close: () => undefined,
        };
      },
    });
    await api.getSnapshot();
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8790/api/snapshot');
    api.connectEvents({ onEvent: () => undefined, onClose: () => undefined });
    expect(urls).toEqual(['ws://127.0.0.1:8790/api/events']);
  });
});

describe('FixturePlayer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
  });
  afterEach(() => vi.useRealTimers());

  const play = async (ms: number) => {
    const store = new WorldStore();
    const player = new FixturePlayer('busy', store);
    player.start();
    await vi.advanceTimersByTimeAsync(ms);
    player.stop();
    return store.getState();
  };

  it('loads the snapshot immediately and reports offline fixture mode', () => {
    const store = new WorldStore();
    new FixturePlayer('quiet', store).start();
    expect(store.getState()).toMatchObject({
      ready: true,
      connection: 'offline',
      source: 'fixture',
    });
    expect(store.getState().factories).toBe(quietSnapshot.factories);
  });

  it('replays the same events at the same times every run', async () => {
    const a = await play(15_000);
    vi.setSystemTime(T);
    const b = await play(15_000);
    expect(a).toEqual(b);
    expect(a.events[0]).toMatchObject({ kind: 'escalation', timestamp: T + 14_000 });
  });

  it('resets to the snapshot and replays on a loop', async () => {
    const afterOne = await play(19_999);
    expect(afterOne.events[0]!.kind).toBe('needs_you');
    vi.setSystemTime(T);
    const justAfterReset = await play(20_000);
    expect(justAfterReset.events).toHaveLength(busySnapshot.events.length);
    vi.setSystemTime(T);
    const secondLoop = await play(22_000);
    expect(secondLoop.events[0]).toMatchObject({ kind: 'verdict', timestamp: T + 20_000 + 2000 });
  });

  it('answers commands with events, not direct state edits', async () => {
    const store = new WorldStore();
    const player = new FixturePlayer('busy', store);
    player.start();
    const before = store.getState().events.length;
    await expect(
      player.sendCommand({ type: 'factory.close', factoryId: BUSY }),
    ).resolves.toMatchObject({ ok: true });
    // The events follow the answer, as they do from the server.
    expect(store.getState().events.length).toBe(before);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().events.length).toBe(before + 1);
    expect(store.getState().factories.find((f) => f.id === BUSY)?.isOpen).toBe(false);
    player.stop();
  });
});

describe('startWorldData', () => {
  it('?fixture= plays a fixture without touching the network', () => {
    const data = startWorldData('?fixture=limit');
    expect(data.store.getState()).toMatchObject({ source: 'fixture', connection: 'offline' });
    expect(data.store.getState().usage?.awaitingCEO).toBe(true);
    data.stop();
  });
});
