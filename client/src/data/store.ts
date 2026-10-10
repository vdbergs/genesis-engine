import type { Agent, Factory, ProposalSummary, Usage, WorldEvent, WorldSnapshot } from '@world/types';

/** How the client is talking to the orchestrator. */
export type ConnectionState = 'connected' | 'reconnecting' | 'offline';

/** Where the data comes from: a live `genesis serve` or a scripted fixture. */
export type DataSource = 'server' | 'fixture';

/** Everything the 3D scene and the HUD read. Replaced, never mutated. */
export interface WorldState {
  /** False until the first snapshot has been applied. */
  ready: boolean;
  connection: ConnectionState;
  source: DataSource;
  generatedAt: number;
  proxyHealthy: boolean;
  /** Tickets waiting in the warehouse, and when the next flight leaves (epoch ms). */
  warehouse: number;
  /** Shipped, unflown tickets the next flight carries. */
  pendingCrates: number;
  nextDeparture: number | null;
  /** Rejected proposals in the recycling yard bin as of the snapshot; undefined when the server does not say. */
  recyclingBin?: number;
  /** Set while Genesis drains for a restart: tickets still finishing, no new work. */
  draining: { tickets: number } | null;
  /** Changes merged to main since the running build started, waiting to go live. */
  pendingChanges: { count: number; urgent: number; oldestAt: number; due: boolean; detectedAt: number } | null;
  /** HQ's gate is closed: a drain began and has not finished. No new workers leave for a factory. */
  gateClosed: boolean;
  /** Epoch ms the open Headroom outage began, or null when Headroom is up. */
  headroomDownSince: number | null;
  /** Workers (`factory:agent`) that were already out when the gate closed; they finish their trip. */
  runningAtDrain: string[];
  /** Tickets the file-overlap scheduler holds back, each with the ticket blocking it, oldest first. */
  held: Array<{ ticket: number; blocker: number }>;
  /** Tickets whose line the Foreman found stalled (no activity), until it resumes or the ticket leaves the line. */
  stalled: Array<{ factory: string; ticket: number }>;
  /** Set when the server is replaying a recording: the playback speed. Null when live. */
  replay: { speed: number } | null;
  usage: Usage | null;
  factories: Factory[];
  /** Pending CEO proposals. */
  proposals: ProposalSummary[];
  /** Proposals the CEO filed automatically today. */
  autoFiled: ProposalSummary[];
  /** Newest first, capped at MAX_EVENTS. */
  events: WorldEvent[];
  /** Issue titles by number (from the server); empty in fixtures without them. */
  issueTitles: Record<string, string>;
  /** Mechanics the scripted tour has shown, once each, in the order they first happened. */
  mechanics: string[];
}

/** Slices a subscriber can listen to; a listener fires only when its slice changes. */
export type Slice = 'factories' | 'usage' | 'events' | 'connection' | 'hq' | 'proposals';

export const MAX_EVENTS = 200;

export function initialState(): WorldState {
  return {
    ready: false,
    connection: 'reconnecting',
    source: 'server',
    generatedAt: 0,
    proxyHealthy: true,
    warehouse: 0,
    pendingCrates: 0,
    nextDeparture: null,
    draining: null,
    pendingChanges: null,
    gateClosed: false,
    headroomDownSince: null,
    runningAtDrain: [],
    held: [],
    stalled: [],
    replay: null,
    usage: null,
    factories: [],
    proposals: [],
    autoFiled: [],
    events: [],
    issueTitles: {},
    mechanics: [],
  };
}

function mapFactory(factories: Factory[], id: string, update: (f: Factory) => Factory): Factory[] {
  return factories.map((f) => (f.id === id ? update(f) : f));
}

/** Update the agents of a factory that satisfy `match`. */
function mapAgents(
  factory: Factory,
  match: (a: Agent) => boolean,
  update: (a: Agent) => Agent,
): Factory {
  return {
    ...factory,
    zones: factory.zones.map((z) => ({
      ...z,
      agents: z.agents.map((a) => (match(a) ? update(a) : a)),
    })),
  };
}

/** Keys (`factory:agent`) of the workers on a ticket, the same keys the commuters use. */
export function busyWorkerKeys(factories: readonly Factory[]): string[] {
  return factories.flatMap((f) =>
    f.zones.flatMap((z) => z.agents.filter((a) => a.role === 'worker' && a.currentIssue !== null).map((a) => `${f.id}:${a.id}`)),
  );
}

/** Pure reducer: the state after one event. The feed gets every event. */
export function applyEvent(state: WorldState, event: WorldEvent): WorldState {
  const next: WorldState = { ...state, events: [event, ...state.events].slice(0, MAX_EVENTS) };
  switch (event.kind) {
    case 'issue_started':
      next.factories = mapFactory(state.factories, event.factory, (f) => {
        // The event does not name an agent: hand the issue to the first idle worker.
        let assigned = false;
        return mapAgents(
          f,
          (a) => {
            if (assigned || a.role !== 'worker' || a.currentIssue !== null) return false;
            assigned = true;
            return true;
          },
          (a) => ({ ...a, currentIssue: event.issue, round: undefined, activity: 'working' }),
        );
      });
      break;
    case 'headroom_outage_start':
      next.headroomDownSince = event.timestamp;
      break;
    case 'headroom_outage_end':
      next.headroomDownSince = null;
      break;
    case 'drain_started':
      next.gateClosed = true;
      next.runningAtDrain = busyWorkerKeys(state.factories);
      break;
    case 'drain_finished':
      next.gateClosed = false;
      next.runningAtDrain = [];
      break;
    case 'ticket_held': {
      const entry = { ticket: event.ticket, blocker: event.blocker };
      next.held = state.held.some((h) => h.ticket === event.ticket)
        ? state.held.map((h) => (h.ticket === event.ticket ? entry : h))
        : [...state.held, entry];
      break;
    }
    case 'ticket_released':
      next.held = state.held.filter((h) => h.ticket !== event.ticket);
      break;
    case 'line_stalled':
      next.stalled = state.stalled.some((s) => s.factory === event.factory && s.ticket === event.ticket)
        ? state.stalled
        : [...state.stalled, { factory: event.factory, ticket: event.ticket }];
      break;
    case 'line_resumed':
      next.stalled = state.stalled.filter((s) => !(s.factory === event.factory && s.ticket === event.ticket));
      break;
    case 'issue_finished':
      next.stalled = state.stalled.filter((s) => !(s.factory === event.factory && s.ticket === event.issue));
      next.factories = mapFactory(state.factories, event.factory, (f) => ({
        ...mapAgents(
          f,
          (a) => a.currentIssue === event.issue,
          (a) => ({ ...a, currentIssue: null, round: undefined, activity: 'idle', contextFill: 0 }),
        ),
        nameplate: f.nameplate === 'needs-you' ? 'normal' : f.nameplate,
      }));
      // A merge puts a crate in the warehouse; the next snapshot sets the server's exact count.
      next.warehouse = state.warehouse + 1;
      break;
    case 'compact':
      next.factories = mapFactory(state.factories, event.factory, (f) =>
        mapAgents(
          f,
          (a) => a.currentIssue === event.issue,
          (a) => ({ ...a, activity: 'compacting' }),
        ),
      );
      break;
    case 'clear':
      next.factories = mapFactory(state.factories, event.factory, (f) =>
        mapAgents(
          f,
          (a) => a.currentIssue === event.issue,
          (a) => ({ ...a, activity: 'working', contextFill: 0 }),
        ),
      );
      break;
    case 'needs_you':
      next.factories = mapFactory(state.factories, event.factory, (f) => ({
        ...f,
        nameplate: 'needs-you',
      }));
      break;
    case 'factory_opened':
      next.factories = mapFactory(state.factories, event.factory, (f) => ({
        ...f,
        isOpen: true,
        nameplate: f.nameplate === 'paused-awaiting-CEO' ? 'normal' : f.nameplate,
      }));
      if (state.usage?.awaitingCEO) next.usage = { ...state.usage, awaitingCEO: false };
      break;
    case 'factory_closed':
      next.factories = mapFactory(state.factories, event.factory, (f) => ({ ...f, isOpen: false }));
      break;
    case 'limit_reached':
      next.factories = mapFactory(state.factories, event.factory, (f) => ({
        ...f,
        isOpen: false,
        nameplate: 'paused-awaiting-CEO',
      }));
      if (state.usage) next.usage = { ...state.usage, awaitingCEO: true, alertLevel: 'red' };
      break;
    case 'usage_alert':
      if (state.usage) next.usage = { ...state.usage, alertLevel: event.level };
      break;
    case 'proxy_down':
      next.proxyHealthy = false;
      break;
    case 'flight':
      // A shipped flight takes its cargo out of the warehouse; grounded and empty leave it.
      if (event.status === 'shipped') next.warehouse = Math.max(0, state.warehouse - event.items);
      break;
    case 'summary':
      next.factories = mapFactory(state.factories, event.factory, (f) =>
        mapAgents(
          f,
          (a) => a.id === event.agentId,
          (a) => ({
            ...a,
            ...(event.round !== undefined ? { round: event.round } : {}),
            summary: { text: event.text, updatedAt: event.timestamp },
          }),
        ),
      );
      break;
    case 'escalation':
    case 'verdict':
      // Feed only: the event carries no state beyond what the next snapshot holds.
      break;
  }
  return next;
}

type Listener = (state: WorldState) => void;

/**
 * The one world store. State changes only through `applySnapshot`, `applyEvent`
 * and `setConnection`; commands never touch it directly (no optimistic state).
 */
export class WorldStore {
  private state: WorldState = initialState();
  private listeners = new Map<Slice, Set<Listener>>();
  private all = new Set<Listener>();

  getState(): WorldState {
    return this.state;
  }

  /** Listen to one slice (fires only when that slice changed) or, with null, every change. */
  subscribe(slice: Slice | null, listener: Listener): () => void {
    let set = slice === null ? this.all : this.listeners.get(slice);
    if (!set) {
      set = new Set();
      this.listeners.set(slice as Slice, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  applySnapshot(snapshot: WorldSnapshot): void {
    const draining = snapshot.hq.draining ?? null;
    // A reload mid-drain: the gate is closed, and the busy workers are the ones already out.
    const closing = draining !== null && !this.state.gateClosed;
    this.commit({
      ...this.state,
      gateClosed: draining !== null,
      runningAtDrain:
        draining === null ? [] : closing ? busyWorkerKeys(snapshot.factories) : this.state.runningAtDrain,
      ready: true,
      generatedAt: snapshot.generatedAt,
      proxyHealthy: snapshot.hq.proxyHealthy,
      warehouse: snapshot.hq.warehouse ?? 0,
      pendingCrates: snapshot.hq.pendingCrates ?? 0,
      nextDeparture: snapshot.hq.nextDeparture ?? null,
      ...(snapshot.hq.recyclingBin !== undefined ? { recyclingBin: snapshot.hq.recyclingBin } : {}),
      draining: snapshot.hq.draining ?? null,
      pendingChanges: snapshot.hq.pendingChanges ?? null,
      replay: snapshot.hq.replay ?? null,
      usage: snapshot.hq.usage,
      factories: snapshot.factories,
      // A snapshot replaces what the events built up: a stall stays only while its ticket is still on a line.
      stalled: this.state.stalled.filter((s) =>
        snapshot.factories.some((f) => f.id === s.factory && f.zones.some((z) => z.agents.some((a) => a.currentIssue === s.ticket))),
      ),
      proposals: snapshot.proposals ?? [],
      autoFiled: snapshot.autoFiled ?? [],
      events: snapshot.events.slice(0, MAX_EVENTS),
      issueTitles: snapshot.issueTitles ?? this.state.issueTitles,
    });
  }

  /**
   * A quiet re-read while the socket is live: takes what the events do not carry (new CEO
   * proposals, needs-you, usage, factories, the warehouse) from a fresh snapshot, keeping each
   * slice's old value when nothing in it changed, so nothing redraws for no reason. The event
   * list and `generatedAt` stay as the socket made them: live events alone ring alerts and send
   * crews, and a refresh never replays history.
   */
  refreshSnapshot(snapshot: WorldSnapshot): void {
    if (!this.state.ready) {
      this.applySnapshot(snapshot);
      return;
    }
    const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
    const keep = <T>(old: T, fresh: T): T => (same(old, fresh) ? old : fresh);
    const prev = this.state;
    const next: WorldState = {
      ...prev,
      proxyHealthy: snapshot.hq.proxyHealthy,
      warehouse: snapshot.hq.warehouse ?? 0,
      pendingCrates: snapshot.hq.pendingCrates ?? 0,
      nextDeparture: snapshot.hq.nextDeparture ?? null,
      ...(snapshot.hq.recyclingBin !== undefined ? { recyclingBin: snapshot.hq.recyclingBin } : {}),
      draining: keep(prev.draining, snapshot.hq.draining ?? null),
      pendingChanges: keep(prev.pendingChanges, snapshot.hq.pendingChanges ?? null),
      usage: keep(prev.usage, snapshot.hq.usage),
      factories: keep(prev.factories, snapshot.factories),
      proposals: keep(prev.proposals, snapshot.proposals ?? []),
      autoFiled: keep(prev.autoFiled, snapshot.autoFiled ?? []),
      issueTitles: keep(prev.issueTitles, snapshot.issueTitles ?? prev.issueTitles),
    };
    const unchanged =
      next.proxyHealthy === prev.proxyHealthy &&
      next.warehouse === prev.warehouse &&
      next.pendingCrates === prev.pendingCrates &&
      next.nextDeparture === prev.nextDeparture &&
      next.recyclingBin === prev.recyclingBin &&
      next.draining === prev.draining &&
      next.pendingChanges === prev.pendingChanges &&
      next.usage === prev.usage &&
      next.factories === prev.factories &&
      next.proposals === prev.proposals &&
      next.autoFiled === prev.autoFiled &&
      next.issueTitles === prev.issueTitles;
    if (!unchanged) this.commit(next);
  }

  applyEvent(event: WorldEvent): void {
    this.commit(applyEvent(this.state, event));
  }

  /** Note that a mechanic happened (the tour's tag); a repeat changes nothing. */
  recordMechanic(tag: string): void {
    if (this.state.mechanics.includes(tag)) return;
    this.commit({ ...this.state, mechanics: [...this.state.mechanics, tag] });
  }

  /** Forget everything the world learned (the tour's restart); the connection stays. */
  reset(): void {
    this.commit({ ...initialState(), connection: this.state.connection, source: this.state.source });
  }

  setConnection(connection: ConnectionState, source: DataSource = this.state.source): void {
    this.commit({ ...this.state, connection, source });
  }

  private commit(next: WorldState): void {
    const prev = this.state;
    this.state = next;
    const changed = (s: Slice): boolean => {
      switch (s) {
        case 'factories':
          return prev.factories !== next.factories;
        case 'usage':
          return prev.usage !== next.usage;
        case 'events':
          return prev.events !== next.events;
        case 'connection':
          return prev.connection !== next.connection || prev.source !== next.source;
        case 'proposals':
          return prev.proposals !== next.proposals || prev.autoFiled !== next.autoFiled;
        case 'hq':
          return (
            prev.proxyHealthy !== next.proxyHealthy ||
            prev.warehouse !== next.warehouse ||
            prev.pendingCrates !== next.pendingCrates ||
            prev.nextDeparture !== next.nextDeparture ||
            prev.recyclingBin !== next.recyclingBin ||
            prev.draining !== next.draining ||
            prev.pendingChanges !== next.pendingChanges ||
            prev.gateClosed !== next.gateClosed ||
            prev.headroomDownSince !== next.headroomDownSince ||
            prev.replay?.speed !== next.replay?.speed
          );
      }
    };
    for (const [slice, set] of this.listeners) {
      if (changed(slice)) for (const l of [...set]) l(next);
    }
    for (const l of [...this.all]) l(next);
  }
}
