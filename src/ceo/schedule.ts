/**
 * CEO Scheduler: plans automatically when the queue runs low.
 *
 * Every `pollMs` it reads the queue state, decides whether to plan based on
 * queue depth and timing, then plans and optionally auto-approves proposals.
 * Each plan run is logged with its reason. The attempt time is recorded before
 * planning, so a failed plan is logged and not retried until `plan_minutes` pass.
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
  /** The greybox sign-off; while it is missing, painterly and final-art proposals are dropped. */
  greybox?: { signedOff: () => boolean };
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
  /** True while Genesis drains for a restart: no new planning starts. */
  isDraining?: () => boolean;
}

export interface CeoSchedule {
  /** Wake once now; resolves when done. A no-op after stop(). */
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
    greybox,
    notifier,
    isPaused,
    pollMs = 60_000,
    log = console.log,
    now = Date.now,
    isDraining,
  } = options;

  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();
  let pending = 0;
  let lastPlanAt: number | null = null;
  let stopped = false;
  let lastSkip: string | null = null;

  const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  const runOnce = async (): Promise<void> => {
    if (stopped) return;
    if (isDraining?.()) {
      if (lastSkip !== 'draining') log('CEO: draining, no new planning');
      lastSkip = 'draining';
      return;
    }
    const { queue, context } = await getState();
    const config_ceo = ceoConfig(config);
    const timeSinceLastPlan = lastPlanAt === null ? null : now() - lastPlanAt;
    const decision = shouldPlanNow(queue, config_ceo, isPaused(), timeSinceLastPlan);

    if (!decision.shouldPlan) {
      // Log only when the reason changes, so an idle CEO stays quiet at every poll.
      if (decision.reason !== lastSkip) log(`CEO: ${decision.reason}`);
      lastSkip = decision.reason;
      return;
    }
    lastSkip = null;
    if (stopped) return;

    log(`CEO: planning (${decision.reason})`);
    // Record the attempt now: a failing provider or notifier must not make every poll plan again.
    lastPlanAt = now();

    const proposals = await planProposals({
      provider,
      config,
      context,
      store,
      greybox: greybox && { signedOff: () => greybox.signedOff(), log },
    });
    if (proposals.length === 0) {
      log(`CEO: planned, got 0 proposals`);
      return;
    }

    const stored = store.add(proposals);
    log(`CEO: planned, got ${stored.length} proposal${stored.length !== 1 ? 's' : ''}`);

    if (config_ceo.auto_approve) {
      for (const proposal of stored) {
        try {
          const filed = await approveProposal(store, github, proposal.id);
          log(`CEO: auto-approved #${filed?.issue ?? '?'}`);
        } catch (error) {
          log(`CEO: auto-approve failed for "${proposal.proposal.title}": ${message(error)}`);
        }
      }
    }

    try {
      await notifier.send({
        type: 'ceo_proposals',
        count: stored.length,
        titles: stored.map((p) => p.proposal.title),
      });
    } catch (error) {
      log(`CEO: notify failed: ${message(error)}`);
    }
  };

  const wake = async (): Promise<void> => {
    if (stopped) return;
    pending++;
    running = running.then(async () => {
      try {
        await runOnce();
      } catch (error) {
        log(`CEO: plan failed: ${message(error)}`);
      } finally {
        pending--;
      }
    });
    return running;
  };

  return {
    wake,
    start() {
      if (timer !== null || stopped) return;
      timer = setInterval(() => {
        if (pending === 0) void wake();
      }, pollMs);
      void wake();
    },
    async stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      await running;
    },
  };
}
