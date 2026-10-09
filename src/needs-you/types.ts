/**
 * Needs you escalation: label, comment, and notification when ladder runs out.
 *
 * When an issue reaches the final rung of the escalation ladder, the factory
 * flags it for human review: adds the `needs-you` label, posts a summary
 * comment, and sends a notification to the CEO. Operations are idempotent
 * on the label (GitHubClient.addLabels is already idempotent); the comment
 * and notification are safe to retry or replay.
 */

import type { NeedsYouReason } from './reasons.js';

/** One rung attempt in the escalation history. */
export interface RungAttempt {
  /** Model key (e.g. 'muse', 'sonnet', 'opus'). */
  model: string;
  /** Rounds completed at this rung. */
  rounds: number;
  /** Reason the issue left this rung, if any. */
  reason?: string;
  /** Reviewer and critic notes from every rejected round at this rung. */
  notes?: string[];
}

/** Issue escalation history: which rungs were tried and what happened. */
export interface EscalationHistory {
  /** Rung attempts in order, oldest first. */
  attempts: RungAttempt[];
}

/**
 * Notification callback: injected function to send a needs-you alert to the CEO.
 * Implementations (console, file, SMS) are provided separately so this module
 * has no dependencies on the notifier layer.
 *
 * @param message Human-readable summary for the CEO (e.g. "Factory XYZ issue #42:
 *   Muse tried 3 rounds, Sonnet 2, Opus 2, then rejected. Last error: timeout.")
 */
export type NotifyFunction = (message: string, reason: NeedsYouReason) => Promise<void>;

