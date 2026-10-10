/**
 * Needs you escalation: label, comment, and notification when ladder runs out.
 *
 * When an issue reaches the final rung of the escalation ladder, the factory
 * flags it for human review: adds the `needs-you` label, posts a summary
 * comment, and sends a notification to the CEO. Operations are idempotent
 * on the label (GitHubClient.addLabels is already idempotent); the comment
 * and notification are safe to retry or replay.
 */

import type { GitHubIssue } from '../github/types.js';
import type { EscalationHistory, NotifyFunction } from './types.js';
import { trimNotes } from './trim.js';
import { assertNeedsYouReason, warnIfOtherReason, type NeedsYouReason } from './reasons.js';

const NEEDS_YOU_LABEL = 'needs-you';

/** Format the escalation history into a summary comment. */
function formatSummary(issue: GitHubIssue, history: EscalationHistory, reason: NeedsYouReason): string {
  const lines: string[] = [];
  lines.push(`## Escalation Summary for #${issue.number}`);
  lines.push('');
  lines.push(
    reason === 'owner-review'
        ? "Waiting for the owner's review. The answer comes back to the worker in its next round."
        : 'The escalation ladder has run out. This issue needs human review.',
  );
  lines.push(`**Reason:** ${reason}`);
  lines.push('');

  if (history.attempts.length === 0) {
    lines.push('No attempts recorded.');
  } else {
    lines.push('**Attempts:**');
    for (const attempt of history.attempts) {
      const reason = attempt.reason ? ` — ${attempt.reason}` : '';
      lines.push(`- **${attempt.model}**: ${attempt.rounds} round${attempt.rounds !== 1 ? 's' : ''}${reason}`);
      if (attempt.notes && attempt.notes.length > 0) {
        for (const note of trimNotes(attempt.notes)) {
          lines.push(`  - ${note}`);
        }
      }
    }
  }

  lines.push('');
  lines.push('Remove the `needs-you` label once resolved to allow future automation.');

  return lines.join('\n');
}

/**
 * Handle a needs-you escalation: add label, post comment, send notification.
 * Idempotent on the label; comment is based on presence of the label to detect
 * prior runs; notification is sent on each call.
 */
export async function handleNeedsYou(
  issue: GitHubIssue,
  history: EscalationHistory,
  github: {
    addLabels(issueNumber: number, labels: string[]): Promise<void>;
    comment(issueOrPrNumber: number, body: string): Promise<void>;
  },
  notify: NotifyFunction,
  reason: NeedsYouReason,
  caller = 'handleNeedsYou',
): Promise<void> {
  assertNeedsYouReason(reason);
  warnIfOtherReason(caller, reason);
  const hadLabel = issue.labels.includes(NEEDS_YOU_LABEL);

  async function executeWithRetry(): Promise<void> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await github.addLabels(issue.number, [NEEDS_YOU_LABEL]);

        // A ticket waiting for the owner's sign-off is not an escalation: no summary comment.
        if (!hadLabel && reason !== 'owner-signoff') {
          const summary = formatSummary(issue, history, reason);
          await github.comment(issue.number, summary);
        }

        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }

    console.error(
      `Needs you handler failed for #${issue.number} after 2 attempts:`,
      lastError?.message,
    );
  }

  await executeWithRetry();

  const summary = history.attempts
    .map(
      (a) =>
        `${a.model} (${a.rounds} round${a.rounds !== 1 ? 's' : ''})${a.reason ? ': ' + a.reason : ''}`,
    )
    .join(', ');

  await notify(`Issue #${issue.number}: ${reason === 'owner-review' ? "waiting for the owner's review" : reason === 'owner-signoff' ? 'waiting for your sign-off' : summary}`, reason);
}

/**
 * Check if an issue is blocked by the needs-you label.
 * The dispatcher uses this to skip issues waiting for human review.
 */
export function isBlocked(issue: GitHubIssue): boolean {
  return issue.labels.includes(NEEDS_YOU_LABEL);
}

export type { EscalationHistory, NotifyFunction } from './types.js';
export type { NeedsYouReason } from './reasons.js';
