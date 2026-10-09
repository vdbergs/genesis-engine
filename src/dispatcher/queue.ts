/**
 * Dispatcher queue: pick the next issue that can start, respecting dependencies.
 *
 * Issues are ordered so that issues others depend on are picked first,
 * and issues blocked by open dependencies are skipped.
 */

import type { GitHubClient } from '../github/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { SplitStore } from '../runner/splits.js';

/** Extract issue numbers from "Depends on #N", "Depends on #N, #M", etc. */
export function parseDependencies(body: string): number[] {
  const match = body.match(/Depends on (#\d+(?:\s*,\s*#\d+)*)/i);
  if (!match) return [];
  const ids = match[1].match(/#(\d+)/g);
  if (!ids) return [];
  return ids.map((id) => parseInt(id.slice(1), 10));
}

/**
 * Pick the next issue from a list, respecting dependencies.
 *
 * - Skips issues whose dependencies are open (blocking dependencies).
 * - Orders remaining issues so that blockers are picked before independent issues.
 * - Among issues with no open blockers, prioritizes those that unblock others in the queue.
 *
 * A dependency on a split parent is satisfied once all its parts are closed, even if the parent is still open.
 *
 * Returns the next issue that can start, or undefined if all have blocking dependencies.
 */
export async function pickNextIssue(
  issues: GitHubIssue[],
  github: GitHubClient,
  splits?: SplitStore,
): Promise<GitHubIssue | undefined> {
  if (issues.length === 0) return undefined;

  // Fetch all open issues to check dependencies.
  const openIssues = await github.listOpenIssues();
  const openSet = new Set(openIssues.map((i) => i.number));

  const splitParts = splits?.all() ?? {};
  const blocks = (dep: number): boolean => {
    if (!openSet.has(dep)) return false;
    const parts = splitParts[dep];
    return !parts || parts.some((part) => openSet.has(part));
  };

  // Build a map of which queued issue numbers are depended on by others in the queue.
  const queuedNumbers = new Set(issues.map((i) => i.number));
  const blockedBy = new Map<number, number>();
  for (const issue of issues) {
    const deps = parseDependencies(issue.body);
    for (const dep of deps) {
      if (queuedNumbers.has(dep)) {
        blockedBy.set(issue.number, dep);
        break;
      }
    }
  }
  const isBlocker = new Set<number>();
  for (const dep of blockedBy.values()) {
    isBlocker.add(dep);
  }

  // Score each issue: 0 = no blockers, 1 = has blockers.
  // Secondary score: among score-0 issues, 0 = unblocks others, 1 = independent.
  const scored = issues.map((issue) => {
    const deps = parseDependencies(issue.body);
    const hasBlocker = deps.some(blocks);
    const unblockScore = hasBlocker ? 0 : isBlocker.has(issue.number) ? 0 : 1;
    return { issue, score: hasBlocker ? 1 : 0, unblockScore };
  });

  // Sort by primary score (no blockers first), then unblock score (blockers first),
  // then by issue number (lower first).
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.unblockScore !== b.unblockScore) return a.unblockScore - b.unblockScore;
    return a.issue.number - b.issue.number;
  });

  // Return the first issue if it has no blockers, or undefined if all are blocked.
  const first = scored[0];
  return first?.score === 0 ? first.issue : undefined;
}
