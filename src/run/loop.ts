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
import { closeFinishedParents, type SplitStore } from '../runner/splits.js';
import type { GitHubClient } from '../github/types.js';
import type { Event } from '../events/types.js';

/** Label on issues waiting for the owner; the loop never picks them. */
export const NEEDS_YOU_LABEL = 'needs-you';
export const PARKED_LABEL = 'genesis:parked';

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

/** Where claims live (the local board): one claim per running ticket, with a heartbeat. */
export interface ClaimStore {
  claim(number: number, workerId: string): void;
  heartbeat(number: number): void;
  /** Drop the claim of a run that ended; the release count stays. */
  releaseClaimRow(number: number): void;
  /** The ticket succeeded; its release count starts over. */
  resetReleaseCount(number: number): void;
  /** Release claims without a heartbeat for `timeoutMs`; returns the released ticket numbers. */
  sweepStaleClaims(timeoutMs: number): number[];
  /** Archive tickets that have been on GitHub for `afterMs`; returns the archived ticket numbers. */
  sweepArchive?(afterMs: number): number[];
  /** The claimed ticket that shares a planned file with this one, if any. */
  overlappingClaim?(number: number): { number: number; paths: string[] } | undefined;
  /** Note on the board that the ticket is held back by `blocker`. */
  holdTicket?(number: number, blocker: number): void;
  /** Note on the board that the drain time limit stopped the ticket; its work is saved. */
  noteDrainStopped?(number: number, minutes: number): void;
  /** Note on the board that the ticket is cooling down after a failure, so serve can show why. */
  setCooldown?(number: number, failedAt: number, until: number): void;
  /** Drop the cooldown row (the owner handed the ticket back, or the cooldown ended). */
  clearCooldown?(number: number): void;
  /** The cooldown rows on the board; one missing for a cooled ticket means the owner handed it back. */
  cooldowns?(): Array<{ number: number }>;
  /** When the owner last retried the ticket, if ever. */
  lastOwnerRetryAt?(number: number): number | undefined;
}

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
  /** Claims each running issue and releases the ones whose worker went silent (local board). */
  claims?: ClaimStore;
  /** Split links: parents whose parts have all merged are closed on each tick. */
  splits?: SplitStore;
  /** Hold back a ticket whose planned files overlap a claimed ticket (config `scheduler.serialise_overlaps`). Default true. */
  serialiseOverlaps?: boolean;
  /** Worker id written on claims. Default `<factoryId>-<pid>`. */
  workerId?: string;
  /** A claim without a heartbeat for this long (ms) is released. Default 15 minutes. */
  claimTimeoutMs?: number;
  /** A ticket on GitHub for this long (ms) is archived. Default 2 hours. */
  archiveAfterMs?: number;
  /**
   * Epoch ms of the issue's last sign of progress. The heartbeat only beats while this is newer than
   * the claim timeout, so a hung worker is released. Without it the heartbeat beats for as long as
   * the issue is in flight, which cannot tell a hung runner from a slow one.
   */
  lastActivity?: (issueNumber: number) => number | undefined;
  /** Headroom health probe, run before each tick; the tick is skipped when it fails. */
  healthCheck?: () => Promise<boolean>;
  /** True while a drain is requested: nothing new is picked, running issues finish, then start() resolves 'drained'. */
  isDraining?: () => boolean;
  /** Once a drain has lasted this long (ms), the issues still running are stopped (work committed) and the drain ends. Unset: wait however long they take. */
  maxDrainMs?: number;
}

/** Why start() resolved: shutdown, or a finished drain (the caller exits for a restart). */
export type RunLoopEnd = 'stopped' | 'drained';

export const HEADROOM_DOWN_TITLE = 'Headroom down';

/** RunLoop state during execution. */
interface RunState {
  isShuttingDown: boolean;
  controller: AbortController;
  activeCount: number;
  activeIssueNumbers: Set<number>;
  /** Epoch ms each in-flight issue started. */
  activeStartedAt: Map<number, number>;
  /** Issue number -> epoch ms before which it is not picked again (after a failure). */
  coolingDown: Map<number, { until: number; failedAt: number }>;
  /** Issues this run merged; never picked again (GitHub may lag in closing them). */
  finished: Set<number>;
  /** Per-issue abort controllers, so a released issue can be stopped without stopping the rest. */
  issueControllers: Map<number, AbortController>;
  /** In-flight issues whose claim the sweeper released; their run must not touch the board again. */
  released: Set<number>;
  /** In-flight issues stopped by stopRemaining(); a stopped run is not a failure and is not cooled down. */
  stoppedRemaining: Set<number>;
  /** Tickets the overlap scheduler is holding -> the ticket blocking them. */
  held: Map<number, number>;
  /** Consecutive health check failures. */
  consecutiveHealthCheckFailures: number;
  /** GitHub issue number for 'Headroom down' needs-you prompt (if created). */
  headroomDownIssueNumber?: number;
  /** When the open Headroom outage began (ms); unset while healthy. */
  headroomOutageStartedAt?: number;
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
  private heartbeatTimer: NodeJS.Timeout | null = null;
  /** True once `drain_started` has been recorded. */
  private drainAnnounced = false;
  /** Epoch ms the drain was first seen; null before. */
  private drainStartedAt: number | null = null;
  /** True once the drain deadline stopped the remaining issues. */
  private drainStopped = false;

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
      issueControllers: new Map(),
      released: new Set(),
      stoppedRemaining: new Set(),
      held: new Map(),
      consecutiveHealthCheckFailures: 0,
    };
  }

  /**
   * Start polling the queue with the given interval (ms).
   * Returns a promise that resolves when polling stops (via stop() call or error),
   * or with 'drained' once a drain is requested and nothing is running any more.
   */
  start(intervalMs: number = 1000): Promise<RunLoopEnd> {
    return new Promise((resolve, reject) => {
      this.pollingInterval = setInterval(async () => {
        try {
          await this.tickOnce();
          this.announceDrain();
          this.enforceDrainDeadline();
          if (this.state.isShuttingDown && this.state.activeCount === 0) {
            this.stopPolling();
            resolve('stopped');
          } else if (this.isDraining() && this.state.activeCount === 0 && !this.picking) {
            this.stopPolling();
            this.options.eventLog?.record({
              kind: 'drain_finished',
              factory: this.options.factoryId,
              timestamp: (this.options.now ?? Date.now)(),
            });
            resolve('drained');
          }
        } catch (error) {
          this.stopPolling();
          reject(error);
        }
      }, intervalMs);
    });
  }

  /** Draining now, and how many issues are still finishing. */
  drainStatus(): { draining: boolean; tickets: number } {
    return { draining: this.isDraining(), tickets: this.state.activeCount };
  }

  /** Records `drain_started` once, the first time a drain is seen. */
  private announceDrain(): void {
    if (this.drainAnnounced || !this.isDraining()) return;
    this.drainAnnounced = true;
    this.drainStartedAt = (this.options.now ?? Date.now)();
    this.options.eventLog?.record({
      kind: 'drain_started',
      factory: this.options.factoryId,
      tickets: this.state.activeCount,
      timestamp: (this.options.now ?? Date.now)(),
    });
  }

  // Past the drain time limit, stop what is still running, once; the loop then sees nothing active and resolves 'drained'.
  private enforceDrainDeadline(): void {
    const limit = this.options.maxDrainMs;
    if (limit === undefined || this.drainStopped || this.drainStartedAt === null || !this.isDraining()) return;
    if ((this.options.now ?? Date.now)() - this.drainStartedAt < limit) return;
    this.drainStopped = true;
    const now = (this.options.now ?? Date.now)();
    const minutes = Math.floor((now - this.drainStartedAt) / 60_000);
    for (const ticket of this.state.issueControllers.keys()) {
      this.options.eventLog?.record({ kind: 'drain_stopped', factory: this.options.factoryId, ticket, minutes, timestamp: now });
      try {
        this.options.claims?.noteDrainStopped?.(ticket, minutes);
      } catch (error) {
        console.error(`Could not note the lunch break stop of issue #${ticket} on the board:`, error);
      }
    }
    this.stopRemaining();
  }

  /**
   * Stop every running issue without shutting the loop down: each runner gets its abort signal and
   * commits its work on the ticket's branch before it returns. A stopped issue is not cooled down,
   * and its claim is released when its run ends.
   */
  stopRemaining(): void {
    for (const [number, controller] of this.state.issueControllers) {
      this.state.stoppedRemaining.add(number);
      controller.abort();
    }
  }

  private isDraining(): boolean {
    return this.options.isDraining?.() ?? false;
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
    this.stopHeartbeat();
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
      this.sweepClaims();
      await this.sweepParkedOrClosed();
      this.sweepArchive();
      await this.sweepSplits();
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

    // Draining: running issues finish (no timeout), nothing new starts.
    if (this.isDraining()) {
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
    let boardCooling: Set<number> | undefined;
    try {
      const rows = this.options.claims?.cooldowns?.();
      if (rows) boardCooling = new Set(rows.map((r) => r.number));
    } catch (error) {
      console.error('Could not read the cooldowns from the board:', error);
    }
    // Skip issues waiting on the owner (needs-you) and ones that just failed, or the
    // loop re-picks them every tick and hammers GitHub.
    const availableIssues = allIssues.filter(
      (issue) =>
        !this.state.activeIssueNumbers.has(issue.number) &&
        !issue.labels.includes(NEEDS_YOU_LABEL) &&
        !issue.labels.includes(PARKED_LABEL) &&
        !this.stillCooling(issue.number, now, boardCooling) &&
        !this.state.finished.has(issue.number) &&
        filter(issue),
    );
    const nextIssue = await pickNextIssue(this.withoutHeld(availableIssues), this.options.github, this.options.splits);

    if (!nextIssue) {
      return; // Nothing to do.
    }
    // Filter again: picking awaited GitHub, and the filter may have changed meanwhile
    // (the Chief Engineer reserves an issue it is fixing). Checked and marked active
    // with no await between, so the two cannot both take the issue.
    if (this.state.activeIssueNumbers.has(nextIssue.number) || !filter(nextIssue)) {
      return;
    }

    // Claim before any slot is taken, with no await since the checks above, so a held ticket
    // takes no slot and two ticks cannot both pass the overlap check.
    const claims = this.options.claims;
    if (claims) {
      if (this.overlapBlocker(nextIssue.number) !== undefined) return;
      try {
        claims.claim(nextIssue.number, this.workerId());
        this.startHeartbeat();
      } catch (error) {
        console.error(`Could not claim issue #${nextIssue.number}:`, error);
      }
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
    const controller = new AbortController();
    this.state.issueControllers.set(nextIssue.number, controller);
    const abortWithShutdown = (): void => controller.abort();
    if (this.state.controller.signal.aborted) abortWithShutdown();
    else this.state.controller.signal.addEventListener('abort', abortWithShutdown, { once: true });
    this.runIssueInBackground(nextIssue).catch((error) => {
      console.error(`Error running issue #${nextIssue.number}:`, error);
    });
  }

  // The claimed ticket that shares planned files with this one; fails open (undefined) on a board error.
  private overlapBlocker(issueNumber: number): number | undefined {
    const claims = this.options.claims;
    if (!claims?.overlappingClaim || this.options.serialiseOverlaps === false) return undefined;
    try {
      const blocker = claims.overlappingClaim(issueNumber);
      if (blocker === undefined) {
        this.markReleased(issueNumber);
        return undefined;
      }
      claims.holdTicket?.(issueNumber, blocker.number);
      this.markHeld(issueNumber, blocker.number);
      return blocker.number;
    } catch (error) {
      console.error(`Could not check issue #${issueNumber} for overlapping claims:`, error);
      return undefined;
    }
  }

  // Held tickets are dropped before the pick, so one that ranks first does not stall the queue.
  private withoutHeld(issues: GitHubIssue[]): GitHubIssue[] {
    const kept = issues.filter((issue) => this.overlapBlocker(issue.number) === undefined);
    // A held ticket that left the available list (picked, closed) is let go too.
    const available = new Set(issues.map((issue) => issue.number));
    for (const ticket of [...this.state.held.keys()]) {
      if (!available.has(ticket)) this.markReleased(ticket);
    }
    return kept;
  }

  // Records ticket_held once per hold, however often the check repeats.
  private markHeld(ticket: number, blocker: number): void {
    const already = this.state.held.has(ticket);
    this.state.held.set(ticket, blocker);
    if (already) return;
    this.options.eventLog?.record({
      kind: 'ticket_held',
      factory: this.options.factoryId,
      ticket,
      blocker,
      timestamp: (this.options.now ?? Date.now)(),
    });
  }

  private markReleased(ticket: number): void {
    if (!this.state.held.delete(ticket)) return;
    this.options.eventLog?.record({
      kind: 'ticket_released',
      factory: this.options.factoryId,
      ticket,
      timestamp: (this.options.now ?? Date.now)(),
    });
  }

  private async runIssueInBackground(issue: GitHubIssue): Promise<void> {
    let succeeded = false;
    try {
      const outcome = await this.options.runner.run(issue, this.state.issueControllers.get(issue.number)!.signal);
      console.log(`Issue #${issue.number} completed with outcome: ${outcome}`);
      if (outcome === 'failure' && !this.state.released.has(issue.number) && !this.state.stoppedRemaining.has(issue.number)) this.coolDown(issue.number);
      // Merged: GitHub can still list the issue as open for a moment after the merge
      // closes it, so never pick it again in this run.
      if (outcome === 'success') {
        this.state.finished.add(issue.number);
        succeeded = true;
      }
    } catch (error) {
      if (this.state.controller.signal.aborted) {
        console.log(`Issue #${issue.number} was aborted during shutdown`);
      } else if (this.state.released.has(issue.number)) {
        console.log(`Issue #${issue.number} was aborted: its claim was released`);
      } else if (this.state.stoppedRemaining.has(issue.number)) {
        console.log(`Issue #${issue.number} was stopped`);
      } else {
        console.error(`Issue #${issue.number} failed:`, error);
        this.coolDown(issue.number);
      }
    } finally {
      this.finishClaim(issue.number, succeeded);
      this.state.issueControllers.delete(issue.number);
      this.state.released.delete(issue.number);
      this.state.stoppedRemaining.delete(issue.number);
      this.state.activeCount -= 1;
      this.state.activeIssueNumbers.delete(issue.number);
      this.state.activeStartedAt.delete(issue.number);
    }
  }

  private workerId(): string {
    return this.options.workerId ?? `${this.options.factoryId}-${process.pid}`;
  }

  private claimTimeout(): number {
    return this.options.claimTimeoutMs ?? 15 * 60 * 1000;
  }

  // The run ended: drop its claim, unless the sweeper already released it (that release owns the board state).
  private finishClaim(issueNumber: number, succeeded: boolean): void {
    const claims = this.options.claims;
    if (!claims || this.state.released.has(issueNumber)) return;
    try {
      claims.releaseClaimRow(issueNumber);
      if (succeeded) claims.resetReleaseCount(issueNumber);
    } catch (error) {
      console.error(`Could not clear the claim on issue #${issueNumber}:`, error);
    }
  }

  // Move tickets that have been on GitHub long enough to the archive.
  private sweepArchive(): void {
    const claims = this.options.claims;
    if (!claims?.sweepArchive) return;
    try {
      for (const number of claims.sweepArchive(this.options.archiveAfterMs ?? 2 * 60 * 60 * 1000)) console.log(`Archived ticket #${number}`);
    } catch (error) {
      console.error('Archive sweep failed:', error);
    }
  }

  // Close split parents whose parts have all merged, so nothing waits on them forever.
  private async sweepSplits(): Promise<void> {
    const splits = this.options.splits;
    if (!splits) return;
    try {
      for (const number of await closeFinishedParents(this.options.github, splits)) console.log(`Closed split parent #${number}`);
    } catch (error) {
      console.error('Split sweep failed:', error);
    }
  }

  // Release stale claims; an issue still in flight is aborted so it cannot run on beside its re-queued ticket.
  private sweepClaims(): void {
    if (!this.options.claims) return;
    let released: number[];
    try {
      released = this.options.claims.sweepStaleClaims(this.claimTimeout());
    } catch (error) {
      console.error('Claim sweep failed:', error);
      return;
    }
    for (const number of released) {
      console.log(`Released the stale claim on issue #${number}`);
      if (this.state.activeIssueNumbers.has(number)) {
        this.state.released.add(number);
        this.state.issueControllers.get(number)?.abort();
      }
    }
  }

  // A running ticket that was parked or closed from outside is aborted at its next step boundary, without a cooldown.
  private async sweepParkedOrClosed(): Promise<void> {
    if (this.state.activeIssueNumbers.size === 0) return;
    let open;
    try {
      open = await this.options.github.listOpenIssues();
    } catch (error) {
      console.error('Parked/closed sweep failed:', error);
      return;
    }
    const byNumber = new Map(open.map((issue) => [issue.number, issue]));
    for (const number of this.state.activeIssueNumbers) {
      const issue = byNumber.get(number);
      if (issue && !issue.labels.includes(PARKED_LABEL)) continue;
      if (this.state.stoppedRemaining.has(number)) continue;
      console.log(`Issue #${number} was ${issue ? 'parked' : 'closed'}; stopping its run`);
      this.state.stoppedRemaining.add(number);
      this.state.issueControllers.get(number)?.abort();
    }
  }

  // Beat for every in-flight issue every third of the timeout, while the runner still shows activity.
  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    const timeout = this.claimTimeout();
    this.heartbeatTimer = setInterval(() => {
      const now = (this.options.now ?? Date.now)();
      for (const number of this.state.activeIssueNumbers) {
        if (this.state.released.has(number)) continue;
        if (this.options.lastActivity) {
          const last = this.options.lastActivity(number);
          if (last === undefined || now - last >= timeout) continue;
        }
        try {
          this.options.claims?.heartbeat(number);
        } catch (error) {
          console.error(`Heartbeat failed for issue #${number}:`, error);
        }
      }
    }, Math.max(1, Math.floor(timeout / 3)));
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private coolDown(issueNumber: number): void {
    const now = (this.options.now ?? Date.now)();
    const until = now + (this.options.retryAfterFailureMs ?? 30 * 60 * 1000);
    this.state.coolingDown.set(issueNumber, { until, failedAt: now });
    try {
      this.options.claims?.setCooldown?.(issueNumber, now, until);
    } catch (error) {
      console.error(`Could not record the cooldown of issue #${issueNumber} on the board:`, error);
    }
  }

  /**
   * Is the ticket held back by a failure cooldown? An owner retry newer than the failure, or the
   * owner handing the ticket back (its board row gone), ends the cooldown at once.
   */
  private stillCooling(issueNumber: number, now: number, boardCooling: Set<number> | undefined): boolean {
    const entry = this.state.coolingDown.get(issueNumber);
    if (!entry) return false;
    let handedBack = boardCooling !== undefined && !boardCooling.has(issueNumber);
    if (!handedBack) {
      try {
        const retriedAt = this.options.claims?.lastOwnerRetryAt?.(issueNumber);
        handedBack = retriedAt !== undefined && retriedAt > entry.failedAt;
      } catch (error) {
        console.error(`Could not read the owner retry of issue #${issueNumber}:`, error);
      }
    }
    if (handedBack || entry.until <= now) {
      this.state.coolingDown.delete(issueNumber);
      try {
        this.options.claims?.clearCooldown?.(issueNumber);
      } catch (error) {
        console.error(`Could not clear the cooldown of issue #${issueNumber} on the board:`, error);
      }
      return false;
    }
    return true;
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
      if (this.state.headroomOutageStartedAt !== undefined) {
        const now = (this.options.now ?? Date.now)();
        this.options.eventLog?.record({
          kind: 'headroom_outage_end',
          factory: this.options.factoryId,
          durationMs: now - this.state.headroomOutageStartedAt,
          timestamp: now,
        });
        this.state.headroomOutageStartedAt = undefined;
      }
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
    const downAt = (this.options.now ?? Date.now)();
    if (this.state.headroomOutageStartedAt === undefined) {
      this.state.headroomOutageStartedAt = downAt;
      this.options.eventLog?.record({ kind: 'headroom_outage_start', factory: this.options.factoryId, timestamp: downAt });
    }
    this.options.eventLog?.record({
      kind: 'headroom_down',
      factory: this.options.factoryId,
      consecutiveFailures: this.state.consecutiveHealthCheckFailures,
      timestamp: downAt,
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
          body: 'The Headroom proxy failed 3 health checks in a row. Check the Headroom service; the factory resumes when it is healthy.\n\nNeeds-you reason: headroom-down',
          labels: [NEEDS_YOU_LABEL],
          incident: true,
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
