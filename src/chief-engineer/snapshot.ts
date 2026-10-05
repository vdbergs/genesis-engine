/**
 * Snapshot source for the Chief Engineer: reads GitHub (open PRs, their CI
 * state and QA verdicts, labels, last merge) and the run loop's in-flight
 * issues into the {@link Snapshot} one wake-up decides on.
 *
 * QA verdicts are read from labels on the PR: `qa:failed`, `qa:interrupted`,
 * `qa:needs-human`. A PR labelled `needs-you` is already with the owner and
 * is left out.
 */

import type { GitHubClient, GitHubPullRequest } from '../github/types.js';
import type { CiCause, PrState, QaState, Snapshot } from './index.js';

export const NEEDS_YOU_LABEL = 'needs-you';

/** QA verdict labels the Chief Engineer reads and clears on a PR. */
export const QA_LABELS: Record<Exclude<QaState, 'passed'>, string> = {
  failed: 'qa:failed',
  interrupted: 'qa:interrupted',
  needs_human: 'qa:needs-human',
};

/** Marker an executor of review picks up when the Chief Engineer re-queues QA. */
export const QA_REQUESTED_LABEL = 'qa:requested';

/**
 * Classify a failed check from its log text. A merge conflict is `other`:
 * GitHub's update-branch refuses it, so it goes back to the author instead.
 */
export function classifyCiFailure(log: string): CiCause {
  if (/ERR_PNPM_OUTDATED_LOCKFILE|can only install (packages )?when (your )?package\.json and package-lock\.json|package-lock\.json.{0,40}(not|out of) in sync|lock ?file.{0,40}(out of date|outdated|not up to date)|yarn\.lock needs to be updated/is.test(log)) {
    return 'stale_lockfile';
  }
  if (/(branch|head).{0,40}(behind|out of date)|not up to date with (the )?(base|main)|snapshot.{0,40}(obsolete|mismatch)|\bdrift detected\b/i.test(log)) {
    return 'drift';
  }
  return 'other';
}

/** The issue a PR works on, from its `genesis/issue-N` branch or a `#N` in its body. */
export function issueOfPr(pr: GitHubPullRequest): number | undefined {
  const fromBranch = /(?:^|\/)issue-(\d+)$/.exec(pr.head);
  const fromBody = /(?:closes|fixes|resolves)\s+#(\d+)/i.exec(pr.body);
  const n = fromBranch?.[1] ?? fromBody?.[1];
  return n === undefined ? undefined : Number(n);
}

function qaOf(labels: string[]): QaState | undefined {
  if (labels.includes(QA_LABELS.needs_human)) return 'needs_human';
  if (labels.includes(QA_LABELS.interrupted)) return 'interrupted';
  if (labels.includes(QA_LABELS.failed)) return 'failed';
  return undefined;
}

export interface SnapshotSourceOptions {
  github: GitHubClient;
  /** Issues the run loop is working now. */
  inFlight: () => Array<{ issue: number; startedAt: number }>;
  now?: () => number;
}

/** Build the snapshot for one wake-up. */
export async function buildSnapshot(options: SnapshotSourceOptions): Promise<Snapshot> {
  const { github, inFlight } = options;
  const now = options.now ?? Date.now;
  const prs: PrState[] = [];
  for (const pr of await github.listOpenPullRequests()) {
    if (pr.labels.includes(NEEDS_YOU_LABEL)) continue;
    const checks = await github.getPullRequestChecks(pr.number);
    const state: PrState = { number: pr.number, branch: pr.head, issue: issueOfPr(pr), qa: qaOf(pr.labels), ci: checks.state };
    if (checks.state === 'failure') state.ciCause = classifyCiFailure(await github.getFailedCheckLog(pr.number));
    prs.push(state);
  }
  // No per-agent activity signal exists yet: an in-flight issue counts as active, never silent.
  const agents = inFlight().map(({ issue }) => ({
    id: `issue-${issue}`,
    issue,
    state: 'working' as const,
    lastActivityAt: now(),
  }));
  return { prs, agents, lastMergeAt: await github.getLastMergeTime(), criticalPath: [] };
}
