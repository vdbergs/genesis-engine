/**
 * Serve types: interfaces for the HTTP server and WebSocket connections.
 *
 * Abstracted to allow testing with fake implementations.
 */

import type { FactoryStore } from '../factory/store.js';
import type { EventLog } from '../events/index.js';
import type { UsageLimitsState } from '../usage/limits.js';
import type { LadderConfig } from '../escalation/ladder.js';
import type { GenesisConfig } from '../config/types.js';
import type { Approvals } from '../approvals/index.js';
import type { GitHubClient } from '../github/types.js';
import type { GitRunner } from '../git/worktrees.js';
import type { UsageReadingsSource } from '../usage/readings.js';
import type { LiveData } from './live.js';
import type { ProposalStore } from '../ceo/index.js';
import type { ChatStore } from '../ceo/chat.js';
import type { SpecDeps } from '../ceo/spec.js';
import type { ModelProvider } from '../providers/types.js';
import type { SavingsStore } from '../savings/index.js';
import type { LocalBoard } from '../board/index.js';
import type { ReviewStore } from '../review/index.js';
import type { GreyboxSignoffStore } from '../greybox/index.js';

/** Server configuration. */
export interface ServeConfig {
  port: number;
  staticDir?: string;
  hostname?: string;
}

/** Dependencies for the server. */
export interface ServeDependencies {
  /** Fetch for the Headroom proxy's `/stats-history` (today's savings); tests inject a fake. */
  headroomFetch?: typeof fetch;
  config: GenesisConfig;
  /** State dir shared with `genesis run`; holds the drain request. Without it POST /api/drain answers 501. */
  stateDir?: string;
  /** Starts and cancels a lunch break (announcement included); without it POST /api/drain only writes the drain request. */
  lunch?: { start(reason: string): Promise<unknown>; cancel(): void };
  factoryStore: FactoryStore;
  eventLog: EventLog;
  usageState: UsageLimitsState;
  ladderConfig: LadderConfig;
  /** Live usage readings (the usage file); without it the snapshot's usage meters read empty. */
  usageReadings?: UsageReadingsSource;
  /** The factories (repos) to show, e.g. `owner/repo`; the store's records are added to these. */
  factoryIds?: string[];
  /** Reads in-flight issues, open PRs and Headroom's tokens saved; without it the snapshot has none. */
  live?: { read(): Promise<LiveData> };
  /** How often the server checks the event log for new events to stream (ms); default 1000, 0 disables. */
  eventPollMs?: number;
  version: string;
  /** When this build was made (ms since epoch) and its commit; reported on /api/health. */
  build?: { builtAt: number; commit: string };
  /** Answers approval.approve/deny; without it those commands fail with approvals_unavailable. */
  approvals?: Approvals;
  /** GitHub client; required for the ceo.approve command. */
  github?: GitHubClient;
  /** Proposal store; required for the ceo.* commands. */
  proposalStore?: ProposalStore;
  /** Chat store; required for the CEO chat endpoint. */
  chatStore?: ChatStore;
  /** Owner requests as specs (artist plan, owner approval, then tickets); without it the chat offers no `SPEC:`. */
  specs?: SpecDeps;
  /** Model provider for CEO chat and planning. */
  provider?: ModelProvider;
  /**
   * Reference board: the repo checkout whose docs/visual/references the panel lists. `github`
   * and `gitRunner` let it add references through a PR; without `github`, POST answers 501.
   */
  references?: {
    repoRoot: string;
    github?: GitHubClient;
    gitRunner?: GitRunner;
    baseBranch?: string;
    /** e.g. https://github.com/owner/repo; lets the panel link the issues a reference produced. */
    repoUrl?: string;
  };
  /** Headroom savings records; without it GET /api/headroom/savings reports zeros. */
  savings?: Pick<SavingsStore, 'readAll'>;
  /** Start of this run (epoch ms), the savings report's run window; defaults to when the server was built. */
  runStartedAtMs?: number;
  /** Config file the manager's console edits; without it PUT /api/config answers 501. */
  configPath?: string;
  /** Called after a save with the new config and the sections the server applied live. */
  onConfigReload?: (config: GenesisConfig, applied: string[]) => void;
  /** The local board (tracker: local); without it the /api/board routes answer 404. */
  board?: LocalBoard;
  /** Git runner for the pending-changes tracker; the real git by default. */
  pendingGit?: GitRunner;
  /** The review inbox; without it the /api/reviews routes answer 404. */
  reviews?: ReviewStore;
  /** The greybox sign-off; without it painterly tickets stay Parked and the CEO chat drops them. */
  greybox?: GreyboxSignoffStore;
  /** How often a flight leaves (`flight.minutes`), shown with the board. */
  flightMinutes?: number;
  /** Set in replay mode (`genesis serve --replay`): the playback speed, shown in the HQ panel. */
  replay?: { speed: number };
}
