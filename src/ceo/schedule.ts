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
import type { Event } from '../events/types.js';
import type { ReviewStore } from '../review/store.js';
import { fileProposalDiagram } from '../review/ceo-request.js';
import { RuleClassifier, type IssueClassifier } from '../dispatcher/classify.js';
import {
  ceoConfig,
  planProposals,
  approveProposal,
  shouldPlanNow,
  isAutoApprovable,
  startOfLocalDay,
  DEFAULT_CEO_CONFIG,
  type QueueInfo,
  type PlanContext,
  type ProposalStore,
  type StoredProposal,
} from './index.js';

/** The label an automatically filed ticket carries. */
export const AUTO_APPROVED_LABEL = 'ceo:auto-approved';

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
  /** Where a proposal's diagram is filed as a review request; without it diagrams are not filed. */
  reviews?: ReviewStore;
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
  /** Where the "filed automatically" notice goes, for the event feed. */
  events?: { record(event: Event): void };
  /** Decides what counts as risky; default is the dispatcher's rules from config. */
  classifier?: IssueClassifier;
  /** Lunch breaks: polled each tick; without it the CEO never starts one. */
  lunch?: {
    check(): Promise<{ lunch: boolean; reason: string }>;
    start(reason: string): Promise<void>;
    /** Posts the back-from-lunch notice once, after a restart. */
    back(): Promise<void>;
  };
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
    events,
    factoryId,
  } = options;

  // The dispatcher's risk keywords and labels decide what is too risky to file unasked.
  const classifier =
    options.classifier ??
    new RuleClassifier(config.dispatcher.rules ?? { risk_keywords: [], risk_labels: [], small_keywords: [] });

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
      if (lastSkip !== 'draining') log('CEO: lunch break, no new planning');
      lastSkip = 'draining';
      return;
    }
    if (options.lunch) {
      // Lunch trouble must not stop the planning below.
      try {
        await options.lunch.back();
        const lunch = await options.lunch.check();
        if (lunch.lunch) {
          log(`CEO: lunch break (${lunch.reason})`);
          await options.lunch.start(lunch.reason);
          return;
        }
      } catch (error) {
        log(`CEO: lunch failed: ${message(error)}`);
      }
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
    // Before auto-approve, so a proposal filed at once archives its request right away.
    for (const proposal of stored) fileProposalDiagram(options.reviews, proposal);
    log(`CEO: planned, got ${stored.length} proposal${stored.length !== 1 ? 's' : ''}`);

    const waiting: StoredProposal[] = [];
    if (config_ceo.auto_approve) {
      const cap = config_ceo.auto_approve_max_per_day ?? DEFAULT_CEO_CONFIG.auto_approve_max_per_day!;
      const dayStart = startOfLocalDay(now());
      let filedToday = store.autoFiledSince(dayStart).length;
      let capLogged = false;
      for (const proposal of stored) {
        if (!isAutoApprovable(proposal.proposal, config_ceo, classifier)) {
          waiting.push(proposal);
          continue;
        }
        if (filedToday >= cap) {
          if (!capLogged) log(`CEO: auto-approve cap reached (${cap} today), the rest wait for the owner`);
          capLogged = true;
          waiting.push(proposal);
          continue;
        }
        try {
          const filed = await approveProposal(store, github, proposal.id);
          if (filed?.issue === undefined) {
            waiting.push(proposal);
            continue;
          }
          filedToday++;
          // Mark it first, so the daily cap counts it even if the label fails.
          store.markAutoApproved(proposal.id, now());
          try {
            await github.addLabels(filed.issue, [AUTO_APPROVED_LABEL]);
          } catch (error) {
            log(`CEO: could not label #${filed.issue} ${AUTO_APPROVED_LABEL}: ${message(error)}`);
          }
          log(`CEO: auto-approved #${filed.issue} (${proposal.proposal.category ?? 'other'}):${proposal.proposal.title}`);
          events?.record({
            kind: 'ceo_auto_approved',
            factory: factoryId,
            issue: filed.issue,
            title: proposal.proposal.title,
            category: proposal.proposal.category ?? 'other',
            timestamp: now(),
          });
        } catch (error) {
          log(`CEO: auto-approve failed for "${proposal.proposal.title}": ${message(error)}`);
          waiting.push(proposal);
        }
      }
    } else {
      waiting.push(...stored);
    }

    // The owner is told only about the proposals that still wait for them.
    if (waiting.length === 0) return;
    try {
      await notifier.send({
        type: 'ceo_proposals',
        count: waiting.length,
        titles: waiting.map((p) => p.proposal.title),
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
