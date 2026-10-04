/**
 * StopController: manages graceful stop for running sessions.
 *
 * When a stop is requested (usage limit, manual stop, etc.), the controller:
 * 1. Lets the current turn finish (no mid-edit kills)
 * 2. Commits any changes with a clear message
 * 3. Writes a handoff note for context continuation
 * 4. Exits with status "stopped"
 *
 * Non-Claude workers (Muse Spark, local models) can continue when the reason
 * is a Claude usage limit (config: usage.non_claude_workers_on_stop: continue).
 */

import { GenesisConfig } from '../config/types.js';
import { WorktreeManager } from '../git/worktrees.js';
import { HandoffNote } from './handoff.js';
import { clearHandoffNote, writeHandoffNote } from './handoff-io.js';
import { FileSystem, RealFileSystem } from './handoff-io.js';

/** Reasons a session may stop. */
export type StopReason = 'usage_limit' | 'manual' | 'error' | 'done';

/** State tracking a stop request. */
export interface StopRequest {
  reason: StopReason;
  issueNumber: number;
  message?: string;
}

/** Options for stop behavior. */
export interface StopControllerOptions {
  /** Git worktree manager for commits. */
  worktreeManager: WorktreeManager;
  /** Genesis config (read at init for context.clear_on_issue_done and usage.non_claude_workers_on_stop). */
  config: GenesisConfig;
  /** Filesystem abstraction (for testing). */
  fs?: FileSystem;
}

/**
 * StopController: checks and coordinates graceful stops between turns.
 *
 * Running sessions check `shouldStop()` between turns; when true, the session
 * completes its work via `performStop()`, which commits, writes the handoff
 * note, and returns exit code.
 */
export class StopController {
  private stopRequest: StopRequest | null = null;
  private readonly worktreeManager: WorktreeManager;
  private readonly config: GenesisConfig;
  private readonly fs: FileSystem;

  constructor(options: StopControllerOptions) {
    this.worktreeManager = options.worktreeManager;
    this.config = options.config;
    this.fs = options.fs ?? RealFileSystem;
  }

  /** Request a stop to happen after the current turn. */
  requestStop(reason: StopReason, issueNumber: number, message?: string): void {
    this.stopRequest = { reason, issueNumber, message };
  }

  /** Check if a stop is pending (called between turns). */
  shouldStop(): boolean {
    return this.stopRequest !== null;
  }

  /** Get the current stop request (for inspection). */
  getStopRequest(): StopRequest | null {
    return this.stopRequest;
  }

  /**
   * Execute the graceful stop: commit, write handoff note, and return exit info.
   *
   * The caller must pass the current handoff note (for context compacting, issue
   * work, etc.). The note is cleared when both `context.clear_on_issue_done` is
   * true and reason is 'done'; otherwise it's written for resume.
   *
   * Returns exit code, whether non-Claude workers should continue (per
   * `usage.non_claude_workers_on_stop`), and whether the commit succeeded.
   */
  async performStop(
    currentNote: HandoffNote | null,
    options?: { keepNonClaudeWorkers?: boolean },
  ): Promise<{
    exitCode: number;
    status: 'stopped';
    reason: StopReason;
    continueNonClaudeWorkers: boolean;
    committed: boolean;
  }> {
    if (!this.stopRequest) {
      throw new Error('No stop request pending; call requestStop() first.');
    }

    const { reason, issueNumber, message } = this.stopRequest;
    const keepWorkers = options?.keepNonClaudeWorkers ?? false;
    const configContinueNonClaude = this.config.usage.non_claude_workers_on_stop === 'continue';
    const configClearOnDone = this.config.context.clear_on_issue_done;

    // Commit any pending changes
    const commitMsg =
      message ||
      (reason === 'done'
        ? `Close #${issueNumber}: session complete`
        : `Stop session: ${reason} (issue #${issueNumber})`);

    let committed = false;
    let commitError = false;
    try {
      const result = await this.worktreeManager.commitAll(issueNumber, commitMsg);
      committed = result.committed;
    } catch (error) {
      commitError = true;
      // Commit failed: log and surface the failure to the caller
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`Failed to commit changes for issue ${issueNumber}: ${detail}`);
    }

    // Handle the handoff note based on stop reason and config
    if (configClearOnDone && reason === 'done' && currentNote) {
      // Clear the note when issue is complete (config: context.clear_on_issue_done)
      await clearHandoffNote(
        this.worktreeManager.worktreePath(issueNumber),
        this.fs,
      );
    } else if (currentNote) {
      // Write the note for resume
      await writeHandoffNote(
        this.worktreeManager.worktreePath(issueNumber),
        currentNote,
        this.fs,
      );
    }

    // Clear the stop request now that we've processed it
    this.stopRequest = null;

    // Return exit status: exitCode 0 if commit succeeded or nothing to commit,
    // exitCode 1 if commit was attempted but failed.
    return {
      exitCode: commitError ? 1 : 0,
      status: 'stopped' as const,
      reason,
      continueNonClaudeWorkers:
        (keepWorkers || configContinueNonClaude) && reason === 'usage_limit',
      committed: committed && !commitError,
    };
  }

  /** Reset the controller (clear any pending stop). */
  reset(): void {
    this.stopRequest = null;
  }
}
