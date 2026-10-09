/**
 * Snapshot source for the Chief Engineer: reads GitHub (open PRs, their CI
 * state, issue labels, last merge) and the run loop's in-flight issues into
 * the {@link Snapshot} one wake-up decides on.
 *
 * Genesis reviews inside the issue run, so a review is "interrupted" when a
 * PR's issue still carries `genesis:review`, `genesis:critic` or `genesis:approved` but no run
 * is working it (the process restarted or crashed mid-review). The older
 * `qa:*` labels on a PR are still honoured. PRs whose issue the run loop is
 * working are left to the loop, and anything labelled `needs-you` (on the PR
 * or its issue) is already with the owner.
 */

import { parseDependencies } from '../dispatcher/queue.js';
import type { GitHubClient, GitHubIssue, GitHubPullRequest } from '../github/types.js';
import { STATE_LABELS } from '../runner/issueRunner.js';
import type { CiCause, PrState, QaState, Snapshot } from './index.js';

export const NEEDS_YOU_LABEL = 'needs-you';

/** QA verdict labels the Chief Engineer reads and clears on a PR. */
export const QA_LABELS: Record<Exclude<QaState, 'passed'>, string> = {
  failed: 'qa:failed',
  interrupted: 'qa:interrupted',
  needs_human: 'qa:needs-human',
};

/** Issue labels that mean a review was under way. */
const REVIEW_LABELS: string[] = [STATE_LABELS.review, STATE_LABELS.critic, STATE_LABELS.qa, STATE_LABELS.approved];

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

function qaOf(labels: string[], issueLabels: string[]): QaState | undefined {
  if (labels.includes(QA_LABELS.needs_human)) return 'needs_human';
  if (labels.includes(QA_LABELS.interrupted)) return 'interrupted';
  if (labels.includes(QA_LABELS.failed)) return 'failed';
  if (issueLabels.some((label) => REVIEW_LABELS.includes(label))) return 'interrupted';
  return undefined;
}

/** Open issues other open issues wait on ("Depends on #N"), most-waited-on first. */
function criticalPathOf(issues: GitHubIssue[]): number[] {
  const open = new Set(issues.map((issue) => issue.number));
  const waiting = new Map<number, number>();
  for (const issue of issues) {
    for (const dep of parseDependencies(issue.body)) {
      if (open.has(dep)) waiting.set(dep, (waiting.get(dep) ?? 0) + 1);
    }
  }
  return [...waiting].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([issue]) => issue);
}

export interface SnapshotSourceOptions {
  github: GitHubClient;
  /** Issues the run loop is working now. */
  inFlight: () => Array<{ issue: number; startedAt: number }>;
  /** Last progress (epoch ms) per running issue; falls back to the run's start. */
  activity?: ReadonlyMap<number, number>;
  /** True on the local board, where a conflict means the base moved on, not that CI failed. */
  local?: boolean;
  /** Drift requeues saved per ticket (the local board); absent: not tracked. */
  driftRequeues?: { driftRequeueCount(issue: number): number };
}

/** Build the snapshot for one wake-up. */
export async function buildSnapshot(options: SnapshotSourceOptions): Promise<Snapshot> {
  const { github, inFlight, activity, local = false, driftRequeues } = options;
  const running = inFlight();
  const busy = new Set(running.map((run) => run.issue));
  const issues = await github.listOpenIssues();
  const labelsOf = new Map(issues.map((issue) => [issue.number, issue.labels]));

  const prs: PrState[] = [];
  for (const pr of await github.listOpenPullRequests()) {
    if (pr.labels.includes(NEEDS_YOU_LABEL)) continue;
    const issue = issueOfPr(pr);
    if (issue !== undefined && busy.has(issue)) continue; // the run loop owns it
    const issueLabels = (issue !== undefined ? labelsOf.get(issue) : undefined) ?? [];
    if (issueLabels.includes(NEEDS_YOU_LABEL)) continue;
    const checks = await github.getPullRequestChecks(pr.number);
    const state: PrState = { number: pr.number, branch: pr.head, issue, qa: qaOf(pr.labels, issueLabels), ci: checks.state };
    if (checks.conflicted) {
      // GitHub runs no CI on a conflicting PR; only the author can resolve it. On the
      // local board the base is stale, so the worker merges the local main.
      state.ci = 'failure';
      state.ciCause = local ? 'drift' : 'other';
    } else if (checks.state === 'failure') {
      state.ciCause = classifyCiFailure(await github.getFailedCheckLog(pr.number));
    }
    if (driftRequeues && issue !== undefined) state.driftRequeues = driftRequeues.driftRequeueCount(issue);
    prs.push(state);
  }

  const agents = running.map(({ issue, startedAt }) => ({
    id: `issue-${issue}`,
    issue,
    state: 'working' as const,
    lastActivityAt: activity?.get(issue) ?? startedAt,
  }));
  return { prs, agents, lastMergeAt: await github.getLastMergeTime(), criticalPath: criticalPathOf(issues) };
}
