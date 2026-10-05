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

/** Server configuration. */
export interface ServeConfig {
  port: number;
  staticDir?: string;
  hostname?: string;
}

/** Dependencies for the server. */
export interface ServeDependencies {
  config: GenesisConfig;
  factoryStore: FactoryStore;
  eventLog: EventLog;
  usageState: UsageLimitsState;
  ladderConfig: LadderConfig;
  version: string;
  /** Answers approval.approve/deny; without it those commands fail with approvals_unavailable. */
  approvals?: Approvals;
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
  /** Config file the manager's console edits; without it PUT /api/config answers 501. */
  configPath?: string;
  /** Called after a save with the new config and the sections the server applied live. */
  onConfigReload?: (config: GenesisConfig, applied: string[]) => void;
}
