/**
 * Laya decision log: every routing and pass/fail decision, fallbacks included, goes to the
 * ticket's history (a comment on the local board) and to the event log.
 */

import type { GitHubClient } from '../github/types.js';
import type { Event } from '../events/types.js';

export interface LayaDecisionRecord {
  role: 'routing' | 'pass_fail';
  /** True when Laya was unavailable or malformed and today's Claude path decided. */
  fallback: boolean;
  detail: string;
}

export type LayaDecisionLog = (record: LayaDecisionRecord) => void | Promise<void>;

export async function recordLayaDecision(
  record: LayaDecisionRecord,
  target: { github: GitHubClient; issue: number; factory: string; eventLog?: { record(event: Event): void } },
): Promise<void> {
  const { github, issue, factory, eventLog } = target;
  eventLog?.record({
    kind: 'laya_decision',
    factory,
    issue,
    role: record.role,
    fallback: record.fallback,
    detail: record.detail,
    timestamp: Date.now(),
  });
  await github
    .comment(issue, `Laya ${record.role}: ${record.detail} (fallback: ${record.fallback ? 'yes' : 'no'})`)
    .catch((error: unknown) => {
      // Best effort: a failed comment must not fail the run.
      console.warn(`Issue #${issue}: could not log the Laya decision: ${error instanceof Error ? error.message : String(error)}`);
    });
}
