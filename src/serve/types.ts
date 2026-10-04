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
}
