import type { CommandResult, WorldCommand } from '@world/commands';
import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { Agent, WorldEvent, WorldSnapshot } from '@world/types';
import type { WorldApi } from './api';
import type { WorldStore } from './store';

export type FixtureName = 'quiet' | 'busy' | 'limit' | 'rescue';

export const FIXTURE_NAMES: readonly FixtureName[] = ['quiet', 'busy', 'limit', 'rescue'];

/**
 * Something to do `at` ms after the loop starts: emit an event (timestamp filled in
 * on emit) or replace the snapshot, for agents arriving and leaving, which events cannot say.
 */
type Step =
  | { at: number; event: (timestamp: number) => WorldEvent }
  | { at: number; snapshot: WorldSnapshot };

interface Fixture {
  snapshot: WorldSnapshot;
  script: Step[];
  /** Length of one loop; the world resets to the snapshot when it ends. */
  loopMs: number;
}

const QUIET = 'owner/quiet-repo';
const BUSY = 'owner/busy-repo';

/** The busy factory with only the given agents beside its worker, to show who is on site. */
function rescueSnapshot(extra: Agent[]): WorldSnapshot {
  const factory = busySnapshot.factories[0];
  const worker = factory.zones[0].agents.find((a) => a.role === 'worker')!;
  return {
    ...busySnapshot,
    factories: [{ ...factory, zones: [{ ...factory.zones[0], agents: [worker, ...extra] }] }],
  };
}

const rescueAgent = (role: 'rescue-senior' | 'rescue-chief', model: string, id: string): Agent => ({
  id,
  role,
  model,
  activity: 'working',
  currentIssue: 39,
  contextFill: 0.2,
});
const SENIOR = rescueAgent('rescue-senior', 'sonnet', 'rescue-senior-1');
const CHIEF = rescueAgent('rescue-chief', 'opus', 'rescue-chief-1');

const FIXTURES: Record<FixtureName, Fixture> = {
  // A senior engineer walks out, the chief drives out, both go home; then the crew tidies a
  // compact, a clear, and the end of the issue. Slow on purpose: the road is long.
  rescue: {
    snapshot: rescueSnapshot([]),
    loopMs: 80_000,
    script: [
      { at: 1000, snapshot: rescueSnapshot([SENIOR]) },
      { at: 3000, snapshot: rescueSnapshot([SENIOR, CHIEF]) },
      { at: 16_000, snapshot: rescueSnapshot([]) },
      {
        at: 26_000,
        event: (timestamp) => ({
          kind: 'compact',
          factory: BUSY,
          issue: 42,
          reason: 'context_70_percent',
          timestamp,
        }),
      },
      {
        at: 40_000,
        event: (timestamp) => ({ kind: 'clear', factory: BUSY, issue: 42, timestamp }),
      },
      { at: 44_000, snapshot: rescueSnapshot([]) },
      {
        at: 48_000,
        event: (timestamp) => ({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp }),
      },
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
        at: 17_000,
        event: (timestamp) => ({ kind: 'needs_you', factory: BUSY, issue: 39, timestamp }),
      },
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
          if ('snapshot' in step) this.store.applySnapshot(step.snapshot);
          else this.store.applyEvent(step.event(loopStart + step.at));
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
