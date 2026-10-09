import type { CommandResult, WorldCommand } from '@world/commands';
import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { Agent, Factory, WorldEvent, WorldSnapshot } from '@world/types';
import type { WorldApi } from './api';
import { TOUR_LENGTH_MS, TOUR_STEPS, playStep, tourSnapshot } from '../tour/tour';
import type { WorldStore } from './store';
import { eventToCommands, runCommands } from '../town/commands';

export type FixtureName = 'quiet' | 'busy' | 'limit' | 'rescue' | 'greybox' | 'tour';

export const FIXTURE_NAMES: readonly FixtureName[] = ['quiet', 'busy', 'limit', 'rescue', 'greybox', 'tour'];

/**
 * An event to emit `at` ms after the loop starts, or a snapshot to swap in (how agents
 * come and go); the timestamp is filled in on emit.
 */
type Step =
  | { at: number; event: (timestamp: number) => WorldEvent }
  | { at: number; snapshot: WorldSnapshot }
  /** A tour step: it changes the store itself and writes its mechanic tag. */
  | { at: number; run: (store: WorldStore, now: number) => void };

interface Fixture {
  snapshot: WorldSnapshot;
  script: Step[];
  /** Length of one loop; the world resets to the snapshot when it ends. */
  loopMs: number;
}

const QUIET = 'owner/quiet-repo';
const BUSY = 'owner/busy-repo';

const agent = (id: string, role: Agent['role'], over: Partial<Agent> = {}): Agent => ({
  id,
  role,
  model: 'sonnet',
  activity: 'working',
  currentIssue: 50,
  contextFill: 0.9,
  ...over,
});

/** The busy factory with one zone holding exactly these agents. */
function rescueSnapshot(...agents: Agent[]): WorldSnapshot {
  const [first] = busySnapshot.factories;
  if (!first) throw new Error('busy fixture has no factory');
  const [zone] = first.zones;
  return {
    ...busySnapshot,
    factories: [{ ...first, zones: [{ id: zone?.id ?? 'main', agents }] }],
  };
}

const worker = agent('worker-1', 'worker');
const senior = agent('senior-1', 'rescue-senior');
const chief = agent('chief-1', 'rescue-chief');
/** A compacting worker brings the zone's own crew in to tidy the clutter. */
const compacting = agent('worker-1', 'worker', { activity: 'compacting' });
/** The greybox line's worker holds a ticket the fixture Staff board has a card for (#233, in progress). */
const greyboxWorker = agent('worker-1', 'worker', { currentIssue: 233 });
const greyboxCompacting = agent('worker-1', 'worker', { activity: 'compacting', currentIssue: 233 });

/**
 * HQ plus four factories in different states: active (with the zone's agents), quiet,
 * closed and needs-you. The gauge stays amber (the busy fixture's usage).
 */
function greyboxSnapshot(...activeAgents: Agent[]): WorldSnapshot {
  const [template] = busySnapshot.factories;
  if (!template) throw new Error('busy fixture has no factory');
  const make = (name: string, over: Partial<Factory>, agents: Agent[]): Factory => ({
    ...template,
    id: `owner/${name}`,
    name,
    repo: `https://github.com/owner/${name}`,
    zones: [{ id: 'main', agents }],
    dockQueue: [],
    needsYou: [],
    ...over,
  });
  // Each factory gets its own idle agent, so agent ids stay unique across the world.
  const idle = (id: string): Agent => agent(id, 'critic', { activity: 'idle', currentIssue: null, contextFill: 0 });
  return {
    ...busySnapshot,
    generatedAt: Date.now(),
    factories: [
      make('active-repo', { isOpen: true, nameplate: 'normal' }, activeAgents),
      make('quiet-repo', { isOpen: true, nameplate: 'normal' }, [idle('critic-quiet')]),
      make('closed-repo', { isOpen: false, nameplate: 'normal' }, []),
      make('needs-you-repo', { isOpen: true, nameplate: 'needs-you', needsYou: [39] }, [idle('critic-needs-you')]),
    ],
    events: [],
  };
}

const FIXTURES: Record<FixtureName, Fixture> = {
  // The owner's sign-off: every mechanic once (client/src/tour/tour.ts), then it starts over.
  tour: {
    snapshot: tourSnapshot(Date.now()),
    loopMs: TOUR_LENGTH_MS + 5000,
    script: TOUR_STEPS.map((step) => ({
      at: step.at,
      run: (store, now) => {
        const error = playStep(store, step, now);
        if (error) console.error(`tour: ${error}`);
      },
    })),
  },
  // The greybox review scene: the senior engineer walks out, the chief arrives by
  // go-kart and the crew tidies, all at the active factory.
  greybox: {
    snapshot: greyboxSnapshot(greyboxWorker),
    loopMs: 60_000,
    script: [
      { at: 1000, snapshot: greyboxSnapshot(greyboxWorker, senior) },
      { at: 3000, snapshot: greyboxSnapshot(greyboxWorker, senior, chief) },
      { at: 8000, snapshot: greyboxSnapshot(greyboxCompacting, senior, chief) },
      { at: 22_000, snapshot: greyboxSnapshot(greyboxWorker, chief) },
      { at: 30_000, snapshot: greyboxSnapshot(greyboxWorker) },
    ],
  },
  quiet: {
    snapshot: quietSnapshot,
    loopMs: 12_000,
    script: [
      {
        at: 2000,
        event: (timestamp) => ({ kind: 'issue_started', factory: QUIET, issue: 7, timestamp }),
      },
      {
        at: 6000,
        event: (timestamp) => ({
          kind: 'verdict',
          factory: QUIET,
          issue: 7,
          role: 'reviewer',
          pass: true,
          timestamp,
        }),
      },
      {
        at: 8000,
        event: (timestamp) => ({ kind: 'issue_finished', factory: QUIET, issue: 7, timestamp }),
      },
    ],
  },
  busy: {
    snapshot: busySnapshot,
    loopMs: 20_000,
    script: [
      {
        at: 1000,
        event: (timestamp) => ({
          kind: 'usage_alert',
          level: 'amber',
          message: 'Weekly usage passed 30% of the limit',
          timestamp,
        }),
      },
      {
        at: 2000,
        event: (timestamp) => ({
          kind: 'verdict',
          factory: BUSY,
          issue: 42,
          role: 'reviewer',
          pass: true,
          timestamp,
        }),
      },
      {
        at: 4000,
        event: (timestamp) => ({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp }),
      },
      {
        at: 6000,
        event: (timestamp) => ({ kind: 'issue_started', factory: BUSY, issue: 43, timestamp }),
      },
      {
        at: 9000,
        event: (timestamp) => ({
          kind: 'compact',
          factory: BUSY,
          issue: 43,
          reason: 'context_70_percent',
          timestamp,
        }),
      },
      {
        at: 11_000,
        event: (timestamp) => ({ kind: 'clear', factory: BUSY, issue: 43, timestamp }),
      },
      {
        at: 14_000,
        event: (timestamp) => ({
          kind: 'escalation',
          factory: BUSY,
          issue: 39,
          rung: 3,
          reason: 'max_rounds_exceeded',
          timestamp,
        }),
      },
      {
        at: 16_000,
        event: (timestamp) => ({ kind: 'drain_stopped', factory: BUSY, ticket: 43, minutes: 45, timestamp }),
      },
      {
        at: 17_000,
        event: (timestamp) => ({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp }),
      },
    ],
  },
  // A cluttered zone: the senior engineer walks out and back, the chief arrives by
  // go-kart, and the crew tidies while the worker compacts.
  rescue: {
    snapshot: rescueSnapshot(worker),
    loopMs: 60_000,
    script: [
      { at: 1000, snapshot: rescueSnapshot(worker, senior) },
      { at: 3000, snapshot: rescueSnapshot(worker, senior, chief) },
      { at: 8000, snapshot: rescueSnapshot(compacting, senior, chief) },
      { at: 22_000, snapshot: rescueSnapshot(worker, chief) },
      { at: 30_000, snapshot: rescueSnapshot(worker) },
    ],
  },
  limit: {
    snapshot: limitReachedSnapshot,
    loopMs: 12_000,
    script: [
      {
        at: 4000,
        event: (timestamp) => ({
          kind: 'usage_alert',
          level: 'red',
          message: 'Weekly limit still reached',
          timestamp,
        }),
      },
      {
        at: 8000,
        event: (timestamp) => ({
          kind: 'proxy_down',
          message: 'Headroom proxy not answering',
          timestamp,
        }),
      },
    ],
  },
};

export function isFixtureName(value: string | null): value is FixtureName {
  return FIXTURE_NAMES.includes(value as FixtureName);
}

/**
 * Plays a fixture into the store with no server: applies the snapshot, replays the
 * scripted events on a loop (resetting to the snapshot between loops), and answers
 * commands the way the server would, by emitting events rather than editing state.
 */
export class FixturePlayer implements WorldApi {
  private readonly fixture: Fixture;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private stopped = true;

  constructor(
    name: FixtureName,
    private readonly store: WorldStore,
  ) {
    this.fixture = FIXTURES[name];
  }

  start(): void {
    this.stopped = false;
    this.runLoop();
  }

  stop(): void {
    this.stopped = true;
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  private runLoop(): void {
    if (this.stopped) return;
    this.store.applySnapshot(this.fixture.snapshot);
    this.store.setConnection('offline', 'fixture');
    const loopStart = Date.now();
    for (const step of this.fixture.script) {
      this.timers.push(
        setTimeout(() => {
          if ('snapshot' in step)
            this.store.applySnapshot({ ...step.snapshot, generatedAt: Date.now() });
          else if ('run' in step) step.run(this.store, Date.now());
          else runCommands(eventToCommands(step.event(loopStart + step.at)), this.store);
        }, step.at),
      );
    }
    this.timers.push(setTimeout(() => this.runLoop(), this.fixture.loopMs));
  }

  // WorldApi, so callers can treat the fixture like a server.

  getSnapshot(): Promise<WorldSnapshot> {
    return Promise.resolve(this.fixture.snapshot);
  }

  connectEvents(): () => void {
    return () => undefined;
  }

  sendCommand(command: WorldCommand): Promise<CommandResult> {
    const now = Date.now();
    const state = this.store.getState();
    const emit = (events: WorldEvent[]) => {
      // Like the server, the events arrive after the command has been answered.
      setTimeout(() => events.forEach((e) => this.store.applyEvent(e)), 0);
    };
    switch (command.type) {
      case 'factory.open':
        emit([{ kind: 'factory_opened', factory: command.factoryId, timestamp: now }]);
        break;
      case 'factory.close':
        emit([
          { kind: 'factory_closed', factory: command.factoryId, reason: 'ceo', timestamp: now },
        ]);
        break;
      case 'factory.openAll':
        emit(
          state.factories
            .filter((f) => !f.isOpen)
            .map((f) => ({ kind: 'factory_opened', factory: f.id, timestamp: now })),
        );
        break;
      case 'factory.closeAll':
        emit(
          state.factories
            .filter((f) => f.isOpen)
            .map((f) => ({ kind: 'factory_closed', factory: f.id, reason: 'ceo', timestamp: now })),
        );
        break;
      case 'usage.raiseLimit':
        emit(
          state.factories
            .filter((f) => f.nameplate === 'paused-awaiting-CEO')
            .map((f) => ({ kind: 'factory_opened', factory: f.id, timestamp: now })),
        );
        break;
      case 'usage.keepClosed':
        break;
      case 'needsYou.retry':
      case 'needsYou.dismiss':
        emit(
          state.factories
            .filter((f) => f.nameplate === 'needs-you')
            .map((f) =>
              command.type === 'needsYou.retry'
                ? {
                    kind: 'issue_started',
                    factory: f.id,
                    issue: command.issueNumber,
                    timestamp: now,
                  }
                : {
                    kind: 'issue_finished',
                    factory: f.id,
                    issue: command.issueNumber,
                    timestamp: now,
                  },
            ),
        );
        break;
    }
    return Promise.resolve({ ok: true, events: [] });
  }
}
