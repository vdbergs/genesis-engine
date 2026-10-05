/**
 * CEO Scheduler: plans automatically when the queue runs low.
 *
 * Every `pollMs` it reads the queue state, decides whether to plan based on
 * queue depth and timing, then plans and optionally auto-approves proposals.
 * Each plan run is logged with its reason. A failed plan is logged and retried next poll.
 */

import type { Notifier } from '../notify/index.js';
import type { GenesisConfig } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { GitHubClient } from '../github/types.js';
import {
  ceoConfig,
  planProposals,
  approveProposal,
  shouldPlanNow,
  type QueueInfo,
  type PlanContext,
  type ProposalStore,
} from './index.js';

export interface CeoScheduleOptions {
  /** Reads the queue state and plan context. */
  getState: () => Promise<{ queue: QueueInfo; context: PlanContext }>;
  /** Model provider for planning. */
  provider: ModelProvider;
  /** Genesis config. */
  config: GenesisConfig;
  /** GitHub client for auto-approving. */
  github: GitHubClient;
  /** Proposal store. */
  store: ProposalStore;
  /** Notifier for owner alerts. */
  notifier: Notifier;
  /** Factory ID for logging. */
  factoryId: string;
  /** Whether Claude work is paused (usage limits). */
  isPaused: () => boolean;
  /** Poll interval in ms (default 60s). */
  pollMs?: number;
  /** Logger function (default console.log). */
  log?: (line: string) => void;
  /** Current time function for testing (default Date.now). */
  now?: () => number;
}

export interface CeoSchedule {
  /** Wake once now; resolves when done. */
  wake(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export function createCeoSchedule(options: CeoScheduleOptions): CeoSchedule {
  const {
    getState,
    provider,
    config,
    github,
    store,
    notifier,
    isPaused,
    pollMs = 60_000,
    log = console.log,
    now = Date.now,
  } = options;

  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();
  let pending = 0;
  let lastPlanAt: number | null = null;
  const stopping = new AbortController();

  const wake = async (): Promise<void> => {
    pending++;
    running = running
      .then(async () => {
        try {
          const { queue, context } = await getState();
          const config_ceo = ceoConfig(config);
          const timeSinceLastPlan = lastPlanAt === null ? null : now() - lastPlanAt;
          const decision = shouldPlanNow(queue, config_ceo, isPaused(), timeSinceLastPlan);

          if (!decision.shouldPlan) {
            log(`CEO: ${decision.reason}`);
            return;
          }

          log(`CEO: planning (${decision.reason})`);

          const proposals = await planProposals({ provider, config, context, store });
          if (proposals.length === 0) {
            log(`CEO: planned, got 0 proposals`);
            lastPlanAt = now();
            return;
          }

          const stored = store.add(proposals);
          log(`CEO: planned, got ${stored.length} proposal${stored.length !== 1 ? 's' : ''}`);

          const titles = stored.map((p) => p.proposal.title);
          await notifier.send({
            type: 'ceo_proposals',
            count: stored.length,
            titles,
          });

          if (config_ceo.auto_approve) {
            for (const proposal of stored) {
              try {
                const filed = await approveProposal(store, github, proposal.id);
                log(`CEO: auto-approved #${filed?.issue ?? '?'}`);
              } catch (error) {
                log(`CEO: auto-approve failed for "${proposal.proposal.title}": ${error instanceof Error ? error.message : String(error)}`);
              }
            }
          }

          lastPlanAt = now();
        } catch (error) {
          log(`CEO: plan failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          pending--;
        }
      })
      .catch((error) => {
        log(`CEO: unexpected error in wake: ${error instanceof Error ? error.message : String(error)}`);
      });

    return running;
  };

  return {
    wake,
    start() {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (pending === 0) void wake();
      }, pollMs);
      void wake();
    },
    async stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopping.abort();
      await running;
    },
  };
}
