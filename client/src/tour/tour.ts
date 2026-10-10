/**
 * The greybox tour: one scripted run that sets off every mechanic once, for the owner's sign-off.
 * The steps are the single source of truth: the `?fixture=tour` player and the headless run
 * (`genesis town tour --headless`) both play them. A step writes its mechanic tag to the store
 * only after its check sees the effect, so a tag in the state means the thing happened.
 */
import { busySnapshot } from '@world/fixtures';
import type { Agent, Factory, WorldSnapshot } from '@world/types';
import { WorldStore, type WorldState } from '../data/store';
import { ENTITY_REGISTRY, type EntityType } from '../world/entities';
import { AWAY_MS, CRATE_CAP, TAKEOFF_MS, TAXI_MS } from '../world/flights';
import { ROUND_WARN } from '../world/line-stage';
import { STOP_SIGN_FIRST, STOP_SIGN_SECOND } from './board';

export const MECHANICS = [
  'work',
  'review',
  'rescue',
  'cleaning',
  'needs-you',
  'limits',
  'shipped',
  'flight',
  'checks',
  'drain',
  'gate-hold',
  'round-3',
  'headroom',
  'laya',
  'stop-sign',
  'walker',
  'skipped-flight',
] as const;
export type Mechanic = (typeof MECHANICS)[number];

/** Merges the tour scripts; more than the warehouse draws, so the overflow sign shows too. */
export const SCRIPTED_MERGES = CRATE_CAP + 2;
/** The tour must finish well inside this much simulated time. */
export const TOUR_LIMIT_MS = 120_000;

export const TOUR_FACTORY = 'owner/busy-repo';
const ISSUE = 50;

export interface TourStep {
  /** Ms after the tour starts. */
  at: number;
  /** The mechanic this step shows; absent for set-up and clean-up steps. */
  tag?: Mechanic;
  /** Changes the world only through the store's snapshot and event entry points. */
  apply: (store: WorldStore, now: number) => void;
  /** True when the effect of `apply` is in `after`. */
  check: (after: WorldState, before: WorldState) => boolean;
}

const agent = (id: string, role: Agent['role'], over: Partial<Agent> = {}): Agent => ({
  id,
  role,
  model: 'sonnet',
  activity: 'working',
  currentIssue: ISSUE,
  contextFill: 0.9,
  ...over,
});

const idleWorker = agent('worker-1', 'worker', { activity: 'idle', currentIssue: null, contextFill: 0.3 });
const senior = agent('rescue-senior-1', 'rescue-senior');
const chief = agent('rescue-chief-1', 'rescue-chief');

/** The tour's starting world: the busy factory with one idle worker, nothing waiting, no alerts. */
export function tourSnapshot(now: number): WorldSnapshot {
  const [template] = busySnapshot.factories;
  if (!template) throw new Error('busy fixture has no factory');
  const factory: Factory = {
    ...template,
    id: TOUR_FACTORY,
    isOpen: true,
    nameplate: 'normal',
    zones: [{ id: 'main', agents: [idleWorker] }],
    dockQueue: [],
    needsYou: [],
  };
  return {
    ...busySnapshot,
    generatedAt: now,
    hq: {
      ...busySnapshot.hq,
      usage: { ...busySnapshot.hq.usage, awaitingCEO: false, alertLevel: 'amber' },
      warehouse: 0,
      nextDeparture: null,
    },
    factories: [factory],
    events: [],
  };
}

/** The current state as a snapshot with `changes`, the way the server reports it. */
function snapshotOf(
  state: WorldState,
  now: number,
  changes: { factories?: Factory[]; warehouse?: number },
): WorldSnapshot {
  if (!state.usage) throw new Error('tour has no usage');
  return {
    schemaVersion: '1.0',
    generatedAt: now,
    hq: {
      usage: state.usage,
      proxyHealthy: state.proxyHealthy,
      warehouse: changes.warehouse ?? state.warehouse,
      nextDeparture: state.nextDeparture,
    },
    factories: changes.factories ?? state.factories,
    proposals: state.proposals,
    issueTitles: state.issueTitles,
    events: state.events,
  };
}

const tourFactory = (s: WorldState): Factory | undefined => s.factories.find((f) => f.id === TOUR_FACTORY);
const agents = (s: WorldState): Agent[] => tourFactory(s)?.zones.flatMap((z) => z.agents) ?? [];
const hasAgent = (s: WorldState, role: Agent['role']): boolean => agents(s).some((a) => a.role === role);
const worker = (s: WorldState): Agent | undefined => agents(s).find((a) => a.role === 'worker');

/** Replace the tour factory's agents with the worker plus `others` (a snapshot: how agents come and go). */
function setCrew(store: WorldStore, now: number, others: Agent[]): void {
  const state = store.getState();
  const crew = [worker(state) ?? idleWorker, ...others];
  const factories = state.factories.map((f) =>
    f.id === TOUR_FACTORY ? { ...f, zones: [{ id: 'main', agents: crew }] } : f,
  );
  store.applySnapshot(snapshotOf(state, now, { factories }));
}

const checkSlotCount = (s: WorldState): number => s.events.filter((e) => e.kind === 'check_slot').length;

/** Check-slot events, a millisecond apart so none shares a timestamp; check `id` doubles as its ticket. */
function checkSlotEvents(store: WorldStore, now: number, events: ['queued' | 'started' | 'ended', number][]): void {
  events.forEach(([phase, id], i) => store.applyEvent({ kind: 'check_slot', phase, id, ticket: id, timestamp: now + i }));
}

export const HEADROOM_DOWN_AT = 47_000;
export const HEADROOM_UP_AT = 51_000;
/** The first car leaves; the second leaves this much later, so they reach the same crossing together. */
export const STOP_SIGN_AT = 55_000;
export const STOP_SIGN_GAP = 6000;
/** The cars meet about 13 s after the second one leaves; the walker waits until they are through. */
export const WALKER_AT = STOP_SIGN_AT + STOP_SIGN_GAP + 13_000;
/** Before the first merge (at 30 s), while the warehouse is still empty. */
export const SKIPPED_AT = 21_500;
export const WALKER_ISSUE = 60;
/** The slot with nothing to ship comes first; the grounded and shipped flights are the next two. */
export const SKIPPED_FLIGHT = 1;
const MERGE_START = WALKER_AT + 4000;
const MERGE_GAP = 1000;
const FLIGHT_AT = MERGE_START + SCRIPTED_MERGES * MERGE_GAP + 3000;

// The issue finished at 30 s is the first merge; these bring the warehouse to SCRIPTED_MERGES.
const merges: TourStep[] = Array.from({ length: SCRIPTED_MERGES - 1 }, (_, i) => ({
  at: MERGE_START + i * MERGE_GAP,
  tag: 'shipped' as const,
  apply: (store, now) => {
    const state = store.getState();
    store.applySnapshot(snapshotOf(state, now, { warehouse: state.warehouse + 1 }));
  },
  check: (after, before) => after.warehouse === before.warehouse + 1,
}));

export const TOUR_STEPS: TourStep[] = [
  {
    at: 1000,
    tag: 'work',
    apply: (store, now) =>
      store.applyEvent({ kind: 'issue_started', factory: TOUR_FACTORY, issue: ISSUE, timestamp: now }),
    check: (after) => worker(after)?.currentIssue === ISSUE && worker(after)?.activity === 'working',
  },
  {
    at: 4000,
    tag: 'review',
    apply: (store, now) => {
      const state = store.getState();
      const factories = state.factories.map((f) =>
        f.id === TOUR_FACTORY
          ? { ...f, dockQueue: [{ number: 51, title: 'Add the world state types', waitingMs: 30_000 }] }
          : f,
      );
      store.applySnapshot(snapshotOf(state, now, { factories }));
    },
    check: (after) => (tourFactory(after)?.dockQueue.length ?? 0) > 0,
  },
  {
    at: 6000,
    apply: (store, now) =>
      store.applyEvent({
        kind: 'verdict',
        factory: TOUR_FACTORY,
        issue: 51,
        role: 'reviewer',
        pass: true,
        timestamp: now,
      }),
    check: () => true,
  },
  {
    at: 8000,
    tag: 'rescue',
    apply: (store, now) => setCrew(store, now, [senior]),
    check: (after) => hasAgent(after, 'rescue-senior'),
  },
  {
    at: 11_000,
    tag: 'rescue',
    apply: (store, now) => setCrew(store, now, [senior, chief]),
    check: (after) => hasAgent(after, 'rescue-senior') && hasAgent(after, 'rescue-chief'),
  },
  {
    at: 16_000,
    tag: 'cleaning',
    apply: (store, now) =>
      store.applyEvent({
        kind: 'compact',
        factory: TOUR_FACTORY,
        issue: ISSUE,
        reason: 'context_70_percent',
        timestamp: now,
      }),
    check: (after) => worker(after)?.activity === 'compacting',
  },
  {
    at: 19_000,
    tag: 'cleaning',
    apply: (store, now) =>
      store.applyEvent({ kind: 'clear', factory: TOUR_FACTORY, issue: ISSUE, timestamp: now }),
    check: (after) => worker(after)?.activity === 'working' && worker(after)?.contextFill === 0,
  },
  {
    // The warehouse is empty, so the slot is skipped and the plane stays parked.
    at: SKIPPED_AT,
    tag: 'skipped-flight',
    apply: (store, now) =>
      store.applyEvent({
        kind: 'flight',
        factory: TOUR_FACTORY,
        flight: SKIPPED_FLIGHT,
        status: 'skipped',
        items: 0,
        timestamp: now,
      }),
    check: (after, before) =>
      before.warehouse === 0 && after.events.some((e) => e.kind === 'flight' && e.status === 'skipped' && e.flight === SKIPPED_FLIGHT),
  },
  {
    at: 24_000,
    apply: (store, now) => setCrew(store, now, []),
    check: () => true,
  },
  {
    at: 26_000,
    tag: 'needs-you',
    apply: (store, now) =>
      store.applyEvent({ kind: 'needs_you', factory: TOUR_FACTORY, issue: ISSUE, reason: 'approval', timestamp: now }),
    check: (after) => tourFactory(after)?.nameplate === 'needs-you',
  },
  {
    // All three bays full and a fourth check queued outside.
    at: 27_000,
    tag: 'checks',
    apply: (store, now) => checkSlotEvents(store, now, [['started', 1], ['started', 2], ['started', 3], ['queued', 4]]),
    check: (after, before) => checkSlotCount(after) === checkSlotCount(before) + 4,
  },
  {
    // A fifth check joins the queue.
    at: 27_800,
    apply: (store, now) => checkSlotEvents(store, now, [['queued', 5]]),
    check: () => true,
  },
  {
    // A bay frees up and the first queued car drives in.
    at: 28_500,
    apply: (store, now) => checkSlotEvents(store, now, [['ended', 1], ['started', 4]]),
    check: (after, before) => checkSlotCount(after) === checkSlotCount(before) + 2,
  },
  {
    at: 29_500,
    apply: (store, now) => checkSlotEvents(store, now, [['ended', 2], ['started', 5]]),
    check: (after, before) => checkSlotCount(after) === checkSlotCount(before) + 2,
  },
  {
    at: 29_800,
    apply: (store, now) => checkSlotEvents(store, now, [['ended', 3], ['ended', 4], ['ended', 5]]),
    check: (after, before) => checkSlotCount(after) === checkSlotCount(before) + 3,
  },
  {
    // The gate closes while the ticket is still running.
    at: 29_900,
    tag: 'drain',
    apply: (store, now) =>
      store.applyEvent({ kind: 'drain_started', factory: TOUR_FACTORY, tickets: 1, timestamp: now }),
    check: (after) => after.gateClosed && after.runningAtDrain.length > 0,
  },
  {
    at: 30_000,
    apply: (store, now) =>
      store.applyEvent({ kind: 'issue_finished', factory: TOUR_FACTORY, issue: ISSUE, timestamp: now }),
    check: () => true,
  },
  {
    // The running ticket is done: the gate reopens.
    at: 32_000,
    apply: (store, now) => store.applyEvent({ kind: 'drain_finished', factory: TOUR_FACTORY, timestamp: now }),
    check: () => true,
  },
  {
    at: 34_000,
    tag: 'limits',
    apply: (store, now) => store.applyEvent({ kind: 'limit_reached', factory: TOUR_FACTORY, timestamp: now }),
    check: (after) => after.usage?.awaitingCEO === true,
  },
  {
    at: 38_000,
    apply: (store, now) => store.applyEvent({ kind: 'factory_opened', factory: TOUR_FACTORY, timestamp: now }),
    check: () => true,
  },
  {
    // A fresh ticket for the idle worker; its round counter starts clean.
    at: 39_000,
    apply: (store, now) =>
      store.applyEvent({ kind: 'issue_started', factory: TOUR_FACTORY, issue: ISSUE, timestamp: now }),
    check: () => true,
  },
  {
    at: 40_500,
    tag: 'round-3',
    apply: (store, now) =>
      store.applyEvent({
        kind: 'summary',
        factory: TOUR_FACTORY,
        agentId: 'worker-1',
        issue: ISSUE,
        text: `Worker round ${ROUND_WARN} on issue #${ISSUE}`,
        round: ROUND_WARN,
        timestamp: now,
      }),
    check: (after) => worker(after)?.round === ROUND_WARN,
  },
  {
    // A second ticket on the same files as #51 waits at the HQ gate.
    at: 42_000,
    tag: 'gate-hold',
    apply: (store, now) =>
      store.applyEvent({ kind: 'ticket_held', factory: TOUR_FACTORY, ticket: 52, blocker: 51, timestamp: now }),
    check: (after) => after.held.some((h) => h.ticket === 52),
  },
  {
    at: 46_000,
    apply: (store, now) =>
      store.applyEvent({ kind: 'ticket_released', factory: TOUR_FACTORY, ticket: 52, timestamp: now }),
    check: () => true,
  },
  {
    at: HEADROOM_DOWN_AT,
    tag: 'headroom',
    apply: (store, now) => store.applyEvent({ kind: 'headroom_outage_start', factory: TOUR_FACTORY, timestamp: now }),
    check: (after) => after.headroomDownSince !== null,
  },
  {
    at: HEADROOM_UP_AT,
    tag: 'headroom',
    apply: (store, now) =>
      store.applyEvent({
        kind: 'headroom_outage_end',
        factory: TOUR_FACTORY,
        durationMs: HEADROOM_UP_AT - HEADROOM_DOWN_AT,
        timestamp: now,
      }),
    check: (after, before) => before.headroomDownSince !== null && after.headroomDownSince === null,
  },
  {
    // One local decision and one cloud fallback, a millisecond apart so they are two events.
    at: 53_000,
    tag: 'laya',
    apply: (store, now) => {
      store.applyEvent({ kind: 'laya_decision', factory: TOUR_FACTORY, issue: ISSUE, role: 'routing', fallback: false, timestamp: now });
      store.applyEvent({ kind: 'laya_decision', factory: TOUR_FACTORY, issue: ISSUE, role: 'triage', fallback: true, timestamp: now + 1 });
    },
    check: (after) => {
      const fallbacks = after.events.flatMap((e) => (e.kind === 'laya_decision' ? [e.fallback] : []));
      return fallbacks.includes(false) && fallbacks.includes(true);
    },
  },
  {
    // A ticket leaves HQ for the factory. Its issue event moves the tour board a moment later (the town re-reads it).
    at: STOP_SIGN_AT,
    apply: (store, now) =>
      store.applyEvent({ kind: 'issue_started', factory: TOUR_FACTORY, issue: STOP_SIGN_FIRST, timestamp: now }),
    check: () => true,
  },
  {
    // A second ticket leaves the staff lot for the factory; its road meets the first car's at a stop sign.
    at: STOP_SIGN_AT + STOP_SIGN_GAP,
    tag: 'stop-sign',
    apply: (store, now) =>
      store.applyEvent({ kind: 'issue_started', factory: TOUR_FACTORY, issue: STOP_SIGN_SECOND, timestamp: now }),
    check: (after) => {
      const started = after.events.flatMap((e) => (e.kind === 'issue_started' ? [e.issue] : []));
      return started.includes(STOP_SIGN_FIRST) && started.includes(STOP_SIGN_SECOND);
    },
  },
  {
    // A second worker walks from HQ to the factory.
    at: WALKER_AT,
    tag: 'walker',
    apply: (store, now) =>
      setCrew(store, now, [agent('worker-2', 'worker', { currentIssue: WALKER_ISSUE, contextFill: 0.3 })]),
    check: (after) => agents(after).some((a) => a.id === 'worker-2' && a.currentIssue === WALKER_ISSUE),
  },
  ...merges,
  {
    at: FLIGHT_AT - 2000,
    apply: (store, now) =>
      store.applyEvent({
        kind: 'flight',
        factory: TOUR_FACTORY,
        flight: 2,
        status: 'grounded',
        items: 0,
        timestamp: now,
      }),
    check: () => true,
  },
  {
    at: FLIGHT_AT,
    tag: 'flight',
    apply: (store, now) => {
      const items = store.getState().warehouse;
      // The plane loads the warehouse as the event arrives; the snapshot then empties it, as the server's does.
      store.applyEvent({
        kind: 'flight',
        factory: TOUR_FACTORY,
        flight: 3,
        status: 'shipped',
        items,
        timestamp: now,
      });
      store.applySnapshot(snapshotOf(store.getState(), now, { warehouse: 0 }));
    },
    check: (after, before) => before.warehouse > 0 && after.warehouse === 0,
  },
];

/** When the tour ends: the last step plus the plane's taxi, take-off and time away. */
export const TOUR_LENGTH_MS = FLIGHT_AT + TAXI_MS + TAKEOFF_MS + AWAY_MS;

/** Play one step; returns what went wrong, if anything. */
export function playStep(store: WorldStore, step: TourStep, now: number): string | null {
  const before = store.getState();
  try {
    step.apply(store, now);
  } catch (error) {
    return `step at ${step.at}ms threw: ${String((error as Error)?.message || error)}`;
  }
  if (!step.tag) return null;
  if (!step.check(store.getState(), before)) return `${step.tag} (at ${step.at}ms) did not happen`;
  store.recordMechanic(step.tag);
  return null;
}

/** A clock that jumps straight to the next scheduled time: no real timers, no waiting. */
export class SimClock {
  private time = 0;
  private queue: { at: number; fn: () => void }[] = [];

  now(): number {
    return this.time;
  }

  schedule(at: number, fn: () => void): void {
    this.queue.push({ at, fn });
  }

  /** Run everything scheduled, in time order (ties in the order scheduled). */
  runAll(): void {
    while (this.queue.length > 0) {
      // Array.sort is stable, so ties keep the order they were scheduled in.
      this.queue.sort((a, b) => a.at - b.at);
      const next = this.queue.shift();
      if (!next) break;
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
  }
}

export interface TourResult {
  simulatedMs: number;
  errors: string[];
}

/** Play the whole tour on `store` with no waiting; the clock starts at 0. */
export function runTour(store: WorldStore, clock: SimClock, steps: readonly TourStep[] = TOUR_STEPS): TourResult {
  const errors: string[] = [];
  store.applySnapshot(tourSnapshot(clock.now()));
  store.setConnection('offline', 'fixture');
  for (const step of steps) {
    clock.schedule(step.at, () => {
      const error = playStep(store, step, clock.now());
      if (error) errors.push(error);
    });
  }
  clock.schedule(TOUR_LENGTH_MS, () => undefined);
  clock.runAll();
  return { simulatedMs: clock.now(), errors };
}

/** Which mechanic shows each kind of piece in the legend. */
export const MECHANIC_ENTITIES: Record<Mechanic, EntityType[]> = {
  work: ['worker', 'agent', 'road'],
  review: ['review-crate', 'qa-lab'],
  rescue: ['car'],
  // The cleaning crew is not a legend entry.
  cleaning: [],
  'needs-you': [
    'marker.needs-you',
    'marker.needs-you.unknown',
    'marker.needs-you.rounds-exhausted',
    'marker.needs-you.approval',
    'marker.needs-you.conflict',
    'marker.needs-you.drift',
  ],
  limits: ['marker.fuel-limit'],
  shipped: ['warehouse', 'crate', 'marker.warehouse-overflow'],
  flight: ['airstrip', 'plane', 'marker.plane-grounded', 'marker.countdown'],
  'skipped-flight': ['marker.flight-skipped'],
  // The streets, stop signs and driveways are the town itself, not legend entries.
  'stop-sign': [],
  walker: [],
  checks: ['check-bay', 'check-queue'],
  drain: ['marker.drain-gate'],
  'gate-hold': ['marker.held'],
  'round-3': ['marker.round-badge', 'marker.round-warning'],
  headroom: ['marker.headroom-down'],
  laya: ['laya-desk', 'laya-desk.local', 'laya-desk.fallback'],
};

/**
 * Legend entries that are the town itself rather than a mechanic. The waiting lane and the beacon are part of HQ;
 * the archive truck is part of the archive; the art room's figures and truck are part of the art room;
 * the recycling bin, its figures and the dumpster truck are part of the yard.
 */
export const NON_MECHANIC_ENTITIES: EntityType[] = ['hq', 'factory', 'archive', 'art-room', 'recycling-yard', 'canteen', 'marker.restart-due', 'marker.cooldown', 'marker.stalled'];

/**
 * The legend entries the tour does not show: ones no mechanic claims (and that are not on the
 * non-mechanic list), or whose claiming mechanic has no step in `steps`.
 */
export function missingMechanics(
  legend: Readonly<Record<string, unknown>> = ENTITY_REGISTRY,
  steps: readonly TourStep[] = TOUR_STEPS,
  claims: Readonly<Record<string, readonly string[]>> = MECHANIC_ENTITIES,
  nonMechanic: readonly string[] = NON_MECHANIC_ENTITIES,
): string[] {
  const toured = new Set<string>(steps.flatMap((s) => (s.tag ? [s.tag] : [])));
  return Object.keys(legend).filter((entry) => {
    if (nonMechanic.includes(entry)) return false;
    return !Object.entries(claims).some(([mechanic, entries]) => entries.includes(entry) && toured.has(mechanic));
  });
}

/** Run the tour on a fresh store and report; `code` is the exit code (0 only if the tour is clean). */
export function headlessReport(): { code: number; lines: string[] } {
  const store = new WorldStore();
  const { simulatedMs, errors } = runTour(store, new SimClock());
  const { mechanics, warehouse } = store.getState();
  const absent = MECHANICS.filter((m) => !mechanics.includes(m));
  const ok = errors.length === 0 && absent.length === 0 && warehouse === 0 && simulatedMs < TOUR_LIMIT_MS;
  return {
    code: ok ? 0 : 1,
    lines: [
      ...MECHANICS.map((m) => `${mechanics.includes(m) ? 'ok     ' : 'MISSING'} ${m}`),
      `warehouse ${warehouse} after ${SCRIPTED_MERGES} merges and the flight`,
      `simulated ${(simulatedMs / 1000).toFixed(1)}s of ${TOUR_LIMIT_MS / 1000}s`,
      ...errors.map((e) => `error: ${e}`),
      ok ? 'tour ok' : 'tour FAILED',
    ],
  };
}
