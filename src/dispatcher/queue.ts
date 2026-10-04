/**
 * Dispatcher queue: pick the next issue that can start, respecting dependencies.
 *
 * Issues are ordered so that issues others depend on are picked first,
 * and issues blocked by open dependencies are skipped.
 */

import type { GitHubClient } from '../github/types.js';
import type { GitHubIssue } from '../github/types.js';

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
 * - Orders remaining issues so that issues with open blockers are picked last.
 *
 * Returns the next issue that can start, or undefined if all have blocking dependencies.
 */
export async function pickNextIssue(
  issues: GitHubIssue[],
  github: GitHubClient,
): Promise<GitHubIssue | undefined> {
  if (issues.length === 0) return undefined;

  // Fetch all open issues to check dependencies.
  const openIssues = await github.listOpenIssues();
  const openSet = new Set(openIssues.map((i) => i.number));

  // Score each issue: 0 = no blockers, 1 = has blockers.
  // Lower score is picked first.
  const scored = issues.map((issue) => {
    const deps = parseDependencies(issue.body);
    const hasBlocker = deps.some((dep) => openSet.has(dep));
    return { issue, score: hasBlocker ? 1 : 0 };
  });

  // Sort by score (no blockers first), then by issue number (lower first).
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.issue.number - b.issue.number;
  });

  // Return the first issue if it has no blockers, or undefined if all are blocked.
  const first = scored[0];
  return first?.score === 0 ? first.issue : undefined;
}
