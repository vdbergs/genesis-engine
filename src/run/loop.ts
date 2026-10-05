/**
 * Run loop: polls the dispatcher queue and hands issues to a pluggable runner.
 *
 * On each tick:
 * - Takes the next issue from the queue respecting dependencies
 * - Checks if the factory is open
 * - Checks if Claude work is paused
 * - Respects the concurrency limit
 * - Hands the issue to an IssueRunner
 *
 * Gracefully shuts down on SIGINT/SIGTERM: stops taking work, signals
 * running issues via AbortSignal, waits for them to finish (up to timeout).
 */

import type { GitHubIssue } from '../github/types.js';
import { pickNextIssue } from '../dispatcher/queue.js';
import type { GitHubClient } from '../github/types.js';
import type { Event } from '../events/types.js';

/** Label on issues waiting for the owner; the loop never picks them. */
export const NEEDS_YOU_LABEL = 'needs-you';

/** Outcome of an issue run. */
export type Outcome = 'success' | 'failure';

/** Issue runner interface: takes an issue and returns an outcome. */
export interface IssueRunner {
  run(issue: GitHubIssue, signal: AbortSignal): Promise<Outcome>;
}

/** Fake issue runner for testing. */
export class FakeIssueRunner implements IssueRunner {
  constructor(private outcome: Outcome = 'success') {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async run(_issue: GitHubIssue, _signal: AbortSignal): Promise<Outcome> {
    return this.outcome;
  }
}

/** Checks whether the factory can start a new issue. */
export type CanStartNewIssueFn = (factoryId: string) => boolean;

/** Checks whether Claude work is paused. */
export type IsClaudePausedFn = () => boolean;

/** Options for creating a RunLoop. */
export interface RunLoopOptions {
  /** The factory identifier (used in canStartNewIssue checks). */
  factoryId: string;
  /** GitHub client for fetching issues. */
  github: GitHubClient;
  /** Issue runner that executes each issue. */
  runner: IssueRunner;
  /** Checks if the factory is open for new issues. */
  canStartNewIssue: CanStartNewIssueFn;
  /** Checks if Claude work is paused (usage limits). */
  isClaudePaused: IsClaudePausedFn;
  /** Maximum concurrent issues running at once. */
  maxConcurrent: number;
  /** Timeout (ms) to wait for running issues to finish on shutdown. */
  shutdownTimeoutMs?: number;
  /** Only issues passing this filter are picked (e.g. `--issue 12`, `--label genesis`). */
  issueFilter?: (issue: GitHubIssue) => boolean;
  /** After a failed run, an issue is not picked again for this long (ms). Default 30 minutes. */
  retryAfterFailureMs?: number;
  /** Records `picked` to the event log so the Genesis view shows it. */
  eventLog?: { record(event: Event): void };
  /** Clock, for tests. */
  now?: () => number;
  /** Headroom health probe, run before each tick; the tick is skipped when it fails. */
  healthCheck?: () => Promise<boolean>;
}

const HEADROOM_DOWN_TITLE = 'Headroom down';

/** RunLoop state during execution. */
interface RunState {
  isShuttingDown: boolean;
  controller: AbortController;
  activeCount: number;
  activeIssueNumbers: Set<number>;
  /** Epoch ms each in-flight issue started. */
  activeStartedAt: Map<number, number>;
  /** Issue number -> epoch ms before which it is not picked again (after a failure). */
  coolingDown: Map<number, number>;
  /** Issues this run merged; never picked again (GitHub may lag in closing them). */
  finished: Set<number>;
  /** Consecutive health check failures. */
  consecutiveHealthCheckFailures: number;
  /** GitHub issue number for 'Headroom down' needs-you prompt (if created). */
  headroomDownIssueNumber?: number;
}

/**
 * The run loop: polls the queue, respects limits, and hands issues to the runner.
 *
 * Use start() to begin polling, stop() for graceful shutdown.
 * For testing, tickOnce() processes a single tick without polling.
 */
export class RunLoop {
  private options: RunLoopOptions;
  private state: RunState;
  /** True while a tick is picking an issue. */
  private picking = false;
  private pollingInterval: NodeJS.Timeout | null = null;

  constructor(options: RunLoopOptions) {
    this.options = options;
    this.state = {
      isShuttingDown: false,
      controller: new AbortController(),
      activeCount: 0,
      activeIssueNumbers: new Set(),
      activeStartedAt: new Map(),
      coolingDown: new Map(),
      finished: new Set(),
      consecutiveHealthCheckFailures: 0,
    };
  }

  /**
   * Start polling the queue with the given interval (ms).
   * Returns a promise that resolves when polling stops (via stop() call or error).
   */
  start(intervalMs: number = 1000): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pollingInterval = setInterval(async () => {
        try {
          await this.tickOnce();
          if (this.state.isShuttingDown && this.state.activeCount === 0) {
            this.stopPolling();
            resolve();
          }
        } catch (error) {
          this.stopPolling();
          reject(error);
        }
      }, intervalMs);
    });
  }

  /** Resolve once no issue is running (used by `--once` to let the picked issue finish). */
  async waitForIdle(pollMs: number = 250): Promise<void> {
    while (this.state.activeCount > 0) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  /** Issues running now, with when each started (epoch ms). */
  inFlight(): Array<{ issue: number; startedAt: number }> {
    return [...this.state.activeStartedAt].map(([issue, startedAt]) => ({ issue, startedAt }));
  }

  /** Stop polling and gracefully shut down. */
  async stop(timeoutMs: number = this.options.shutdownTimeoutMs ?? 5000): Promise<void> {
    this.state.isShuttingDown = true;
    this.state.controller.abort();

    const startTime = Date.now();
    while (this.state.activeCount > 0 && Date.now() - startTime < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (this.state.activeCount > 0) {
      console.warn(
        `Shutdown timeout: ${this.state.activeCount} issues still running after ${timeoutMs}ms`,
      );
    }

    this.stopPolling();
  }

  /**
   * Process a single queue tick without polling.
   * Used for testing and the --once flag.
   */
  async tickOnce(): Promise<void> {
    // A tick awaits GitHub before it counts the issue it picked. Overlapping ticks
    // would both see a free slot and run past the concurrency cap, so a tick that
    // starts while another is picking skips.
    if (this.picking) {
      return;
    }
    this.picking = true;
    try {
      if (await this.proxyHealthy()) {
        await this.pickNext();
      }
    } finally {
      this.picking = false;
    }
  }

  private async pickNext(): Promise<void> {
    // Don't take new work if shutting down.
    if (this.state.isShuttingDown) {
      return;
    }

    // Check preconditions.
    if (!this.options.canStartNewIssue(this.options.factoryId)) {
      return; // Factory is closed.
    }

    if (this.options.isClaudePaused()) {
      return; // Claude work is paused.
    }

    if (this.state.activeCount >= this.options.maxConcurrent) {
      return; // At concurrency limit.
    }

    // Pick the next issue from the queue, excluding issues already in flight.
    const allIssues = await this.options.github.listOpenIssues();
    const filter = this.options.issueFilter ?? (() => true);
    const now = (this.options.now ?? Date.now)();
    // Skip issues waiting on the owner (needs-you) and ones that just failed, or the
    // loop re-picks them every tick and hammers GitHub.
    const availableIssues = allIssues.filter(
      (issue) =>
        !this.state.activeIssueNumbers.has(issue.number) &&
        !issue.labels.includes(NEEDS_YOU_LABEL) &&
        (this.state.coolingDown.get(issue.number) ?? 0) <= now &&
        !this.state.finished.has(issue.number) &&
        filter(issue),
    );
    const nextIssue = await pickNextIssue(availableIssues, this.options.github);

    if (!nextIssue) {
      return; // Nothing to do.
    }
    // Filter again: picking awaited GitHub, and the filter may have changed meanwhile
    // (the Chief Engineer reserves an issue it is fixing). Checked and marked active
    // with no await between, so the two cannot both take the issue.
    if (this.state.activeIssueNumbers.has(nextIssue.number) || !filter(nextIssue)) {
      return;
    }

    console.log(`Picked issue #${nextIssue.number}: ${nextIssue.title}`);
    this.options.eventLog?.record({
      kind: 'run_progress',
      factory: this.options.factoryId,
      issue: nextIssue.number,
      stage: 'picked',
      timestamp: now,
    });

    // Run the issue in the background.
    this.state.activeCount += 1;
    this.state.activeIssueNumbers.add(nextIssue.number);
    this.state.activeStartedAt.set(nextIssue.number, Date.now());
    this.runIssueInBackground(nextIssue).catch((error) => {
      console.error(`Error running issue #${nextIssue.number}:`, error);
    });
  }

  private async runIssueInBackground(issue: GitHubIssue): Promise<void> {
    try {
      const outcome = await this.options.runner.run(issue, this.state.controller.signal);
      console.log(`Issue #${issue.number} completed with outcome: ${outcome}`);
      if (outcome === 'failure') this.coolDown(issue.number);
      // Merged: GitHub can still list the issue as open for a moment after the merge
      // closes it, so never pick it again in this run.
      if (outcome === 'success') this.state.finished.add(issue.number);
    } catch (error) {
      if (this.state.controller.signal.aborted) {
        console.log(`Issue #${issue.number} was aborted during shutdown`);
      } else {
        console.error(`Issue #${issue.number} failed:`, error);
        this.coolDown(issue.number);
      }
    } finally {
      this.state.activeCount -= 1;
      this.state.activeIssueNumbers.delete(issue.number);
      this.state.activeStartedAt.delete(issue.number);
    }
  }

  private coolDown(issueNumber: number): void {
    const now = (this.options.now ?? Date.now)();
    this.state.coolingDown.set(issueNumber, now + (this.options.retryAfterFailureMs ?? 30 * 60 * 1000));
  }

  private stopPolling(): void {
    if (this.pollingInterval !== null) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  // Probe Headroom; track consecutive failures and the 'Headroom down' needs-you item.
  private async proxyHealthy(): Promise<boolean> {
    if (!this.options.healthCheck) {
      return true;
    }
    let healthy = false;
    try {
      healthy = await this.options.healthCheck();
    } catch {
      healthy = false;
    }

    if (healthy) {
      this.state.consecutiveHealthCheckFailures = 0;
      try {
        const issueNumber = this.state.headroomDownIssueNumber ?? (await this.findHeadroomDownIssue());
        if (issueNumber !== undefined) {
          this.state.headroomDownIssueNumber = issueNumber;
          await this.options.github.removeLabel(issueNumber, NEEDS_YOU_LABEL);
          await this.options.github.closeIssue(issueNumber);
          // Forget it only once GitHub accepted both calls; otherwise retry next tick.
          this.state.headroomDownIssueNumber = undefined;
        }
      } catch (error) {
        console.error('Failed to resolve Headroom down item:', error);
      }
      return true;
    }

    this.state.consecutiveHealthCheckFailures += 1;
    this.options.eventLog?.record({
      kind: 'headroom_down',
      factory: this.options.factoryId,
      consecutiveFailures: this.state.consecutiveHealthCheckFailures,
      timestamp: (this.options.now ?? Date.now)(),
    });

    if (this.state.consecutiveHealthCheckFailures >= 3 && this.state.headroomDownIssueNumber === undefined) {
      try {
        // A previous run may have left the item open; reuse it rather than duplicate it.
        const existing = await this.findHeadroomDownIssue();
        if (existing !== undefined) {
          this.state.headroomDownIssueNumber = existing;
          return false;
        }
        const created = await this.options.github.createIssue({
          title: HEADROOM_DOWN_TITLE,
          body: 'The Headroom proxy failed 3 health checks in a row. Check the Headroom service; the factory resumes when it is healthy.',
          labels: [NEEDS_YOU_LABEL],
        });
        this.state.headroomDownIssueNumber = created.number;
      } catch (error) {
        console.error('Failed to create needs-you item for Headroom down:', error);
      }
    }
    return false;
  }

  // Open 'Headroom down' needs-you item left by this or an earlier run, if any.
  private async findHeadroomDownIssue(): Promise<number | undefined> {
    const open = await this.options.github.listOpenIssues([NEEDS_YOU_LABEL]);
    return open.find((issue) => issue.title === HEADROOM_DOWN_TITLE)?.number;
  }
}
