/**
 * Replay mode for `genesis serve --replay <file>`: the dependencies that make the server show a
 * recording instead of the live factory. The recording's events go through the same
 * `mapEventToWorldEvent` and `broadcastEvent` channel the live event log uses.
 *
 * Replay never touches the local board: no `LocalBoard` is opened (it would create or change
 * board.db), so the server runs with no board and no GitHub client, and the town's state is
 * derived from the events played so far.
 */

import { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';
import { boardDbPath } from '../board/index.js';
import type { LiveData } from '../serve/live.js';
import type { GenesisServer } from '../serve/server.js';
import { mapEventToWorldEvent } from '../world/snapshot.js';
import { ReplaySource, readRecording, type PlayOptions } from './index.js';

type Stage = 'working' | 'review' | 'approved';

/** The events played so far, in memory: what a client joining mid-replay is shown. */
export class PlayedLog extends EventLog {
  private readonly played: Event[] = [];

  constructor(stateDir: string) {
    super({ stateDir });
  }

  override record(event: Event): void {
    this.played.push(event);
  }

  override getAll(): Event[] {
    return [...this.played];
  }
}

/** Derives what GitHub and the board would report (issues in flight, waiting for the owner, the warehouse) from played events. */
export class ReplayLive {
  private readonly stages = new Map<string, { factory: string; issue: number; stage: Stage; round?: number }>();
  private readonly needsYou = new Map<string, Set<number>>();
  private readonly pulls = new Map<string, Map<number, number>>();
  private readonly rescue: Record<string, number> = {};
  private readonly merged = new Set<string>();
  private cargo = 0;
  private shipped = 0;

  apply(event: Event): void {
    if (event.kind === 'flight') {
      if (event.status === 'shipped') {
        this.shipped += 1;
        this.cargo += event.items.length;
      }
      return;
    }
    if (event.kind === 'escalation') {
      if (event.toRung >= 1) this.rescue[event.factory] = event.issue;
      return;
    }
    if (event.kind === 'review_verdict') {
      if (event.role !== 'reviewer' && event.role !== 'critic') return;
      if (event.pass) {
        this.endRescue(event.factory, event.issue);
        this.setStage(event.factory, event.issue, 'approved');
      } else {
        this.setStage(event.factory, event.issue, 'working');
      }
      return;
    }
    if (event.kind !== 'run_progress') return;

    const key = `${event.factory}#${event.issue}`;
    switch (event.stage) {
      case 'picked':
        this.stages.delete(key); // a new ticket starts again
        this.setStage(event.factory, event.issue, 'working');
        break;
      case 'worker_round':
        this.setStage(event.factory, event.issue, 'working');
        this.stages.set(key, { ...this.stages.get(key)!, round: event.round ?? 1 });
        break;
      case 'pr_opened':
        this.setStage(event.factory, event.issue, 'review');
        if (event.pr !== undefined) this.pullsOf(event.factory).set(event.pr, event.issue);
        break;
      case 'merged':
        this.stages.delete(key);
        this.endRescue(event.factory, event.issue);
        this.merged.add(key);
        for (const [pr, issue] of this.pullsOf(event.factory)) {
          if (issue === event.issue) this.pullsOf(event.factory).delete(pr);
        }
        break;
      case 'needs_you': {
        this.stages.delete(key);
        this.endRescue(event.factory, event.issue);
        const waiting = this.needsYou.get(event.factory) ?? new Set<number>();
        waiting.add(event.issue);
        this.needsYou.set(event.factory, waiting);
        break;
      }
    }
  }

  /** Flights shipped so far: the planes that have departed. */
  departures(): number {
    return this.shipped;
  }

  /** Merged tickets not yet flown out. */
  warehouse(): number {
    return Math.max(0, this.merged.size - this.cargo);
  }

  async read(): Promise<LiveData> {
    const needsYouIssues: Record<string, number[]> = {};
    for (const [factory, issues] of this.needsYou) needsYouIssues[factory] = [...issues];
    const openPulls: NonNullable<LiveData['openPulls']> = {};
    for (const [factory, pulls] of this.pulls) {
      openPulls[factory] = [...pulls].map(([number, issue]) => ({ number, title: `Pull request for #${issue}` }));
    }
    return {
      activeIssues: [...this.stages.values()],
      openPulls,
      needsYouIssues,
      issueTitles: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      warehouse: this.warehouse(),
      rescueIssues: { ...this.rescue },
    };
  }

  private setStage(factory: string, issue: number, stage: Stage): void {
    const round = this.stages.get(`${factory}#${issue}`)?.round;
    this.stages.set(`${factory}#${issue}`, { factory, issue, stage, ...(round !== undefined ? { round } : {}) });
    this.needsYou.get(factory)?.delete(issue);
  }

  private endRescue(factory: string, issue: number): void {
    if (this.rescue[factory] === issue) delete this.rescue[factory];
  }

  private pullsOf(factory: string): Map<number, number> {
    let pulls = this.pulls.get(factory);
    if (!pulls) this.pulls.set(factory, (pulls = new Map()));
    return pulls;
  }
}

export interface ReplayOptions {
  stateDir: string;
  file: string;
  speed: number;
}

export interface ReplayDeps {
  /** Spread into the server's dependencies. Replay has no board and no GitHub client. */
  deps: {
    eventLog: EventLog;
    live: ReplayLive;
    eventPollMs: 0;
    board: undefined;
    github: undefined;
    factoryIds: string[];
    replay: { speed: number };
  };
  /** The board file replay promises not to touch (resolved through `boardDbPath`). */
  boardPath: string;
  /** Planes that have departed so far. */
  departures(): number;
  /** Play the recording into the server's event channel; resolves after the last event. */
  play(server: GenesisServer, options?: Pick<PlayOptions, 'sleep'>): Promise<void>;
  stop(): void;
}

/** Build the replay-mode dependencies for a recording. Throws if the file can't be read. */
export function buildReplayDeps({ stateDir, file, speed }: ReplayOptions): ReplayDeps {
  const source = new ReplaySource(readRecording(file));
  const log = new PlayedLog(stateDir);
  const live = new ReplayLive();
  const factoryIds = [...new Set(source.events().flatMap((e) => ('factory' in e ? [e.factory] : [])))];

  return {
    deps: { eventLog: log, live, eventPollMs: 0, board: undefined, github: undefined, factoryIds, replay: { speed } },
    boardPath: boardDbPath(stateDir),
    departures: () => live.departures(),
    play: (server, options = {}) => {
      let last = 0;
      return source.play(
        (recorded) => {
          // Rebase to the moment of emission, so clients' `timestamp > generatedAt` de-duplication holds.
          last = Math.max(Date.now(), last + 1);
          const event = { ...recorded, timestamp: last } as Event;
          live.apply(event);
          log.record(event);
          const worldEvent = mapEventToWorldEvent(event);
          if (worldEvent) server.broadcastEvent(worldEvent);
        },
        { speed, sleep: options.sleep },
      );
    },
    stop: () => source.stop(),
  };
}
