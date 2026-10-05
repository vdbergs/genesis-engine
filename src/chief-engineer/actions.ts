/**
 * The Chief Engineer's real actions, on the GitHub client, the worktree
 * manager and the notifier. Each method is one step the approvals gate has
 * already allowed; none of them decides anything.
 */

import type { GitHubClient, GitHubIssue } from '../github/types.js';
import type { Notifier } from '../notify/index.js';
import type { ModelProvider } from '../providers/types.js';
import type { RoleAssignment } from '../config/types.js';
import type { WorkerFn, IssueWorkspace } from '../runner/issueRunner.js';
import { STATE_LABELS } from '../runner/issueRunner.js';
import { MAX_FIX_FILES, type ChiefEngineerActions } from './index.js';
import { NEEDS_YOU_LABEL, QA_LABELS, QA_REQUESTED_LABEL } from './snapshot.js';

export interface ChiefEngineerActionsOptions {
  github: GitHubClient;
  notifier: Notifier;
  factoryId: string;
  /** Worktrees for the fix action. */
  workspace: IssueWorkspace;
  worker: WorkerFn;
  provider: ModelProvider;
  /** Model for the fix; `roles.chief_engineer`. */
  role: RoleAssignment;
  testCommand?: string;
  /** True when the run loop is working this issue; the fix then stands aside. */
  isActive?: (issue: number) => boolean;
}

/** Labels that mean Genesis is working an issue; clearing them requeues it. */
const GENESIS_LABELS = [STATE_LABELS.working, STATE_LABELS.review, STATE_LABELS.approved];

/** A unified diff split per file, keyed by its `diff --git` header. */
function diffByFile(diff: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const chunk of diff.split(/^(?=diff --git )/m)) {
    if (chunk.startsWith('diff --git ')) files.set(chunk.slice(0, chunk.indexOf('\n')), chunk);
  }
  return files;
}

/** Files the fix changed: those whose diff against the base is new or differs from before it. */
export function filesChangedByFix(before: string, after: string): number {
  const old = diffByFile(before);
  let changed = 0;
  for (const [header, chunk] of diffByFile(after)) if (old.get(header) !== chunk) changed++;
  return changed;
}

export function createChiefEngineerActions(options: ChiefEngineerActionsOptions): ChiefEngineerActions {
  const { github, notifier, factoryId, workspace, worker, provider, role, testCommand, isActive } = options;

  const requeue = async (issue: number | undefined): Promise<void> => {
    if (issue === undefined) throw new Error('no issue to requeue');
    for (const label of GENESIS_LABELS) await github.removeLabel(issue, label);
  };

  return {
    async requeueQa(pr) {
      for (const label of Object.values(QA_LABELS)) await github.removeLabel(pr, label);
      await github.addLabels(pr, [QA_REQUESTED_LABEL]);
    },

    async updateBranch(pr) {
      await github.updatePullRequestBranch(pr);
    },

    async fix(pr, instructions) {
      if (pr.issue === undefined) throw new Error(`PR #${pr.number} has no issue to work in a worktree`);
      const issue = pr.issue;
      // The worktree and branch are keyed by the issue; pushing there only helps if that is the PR's branch.
      if (pr.branch !== `genesis/issue-${issue}`) {
        throw new Error(`PR #${pr.number} is on ${pr.branch}, not genesis/issue-${issue}; cannot fix it in place`);
      }
      if (isActive?.(issue)) throw new Error(`issue #${issue} is being worked by the run loop; not touching its worktree`);
      // Throws when the worktree exists, before the try, so we never remove one we did not create.
      const worktree = await workspace.create(issue);
      try {
        const before = await workspace.diff(issue);
        const fixIssue: GitHubIssue = {
          number: issue,
          title: `Fix PR #${pr.number}`,
          body: instructions,
          labels: [],
          state: 'open',
        };
        const result = await worker({
          issue: fixIssue,
          worktree: worktree.path,
          provider,
          roleConfig: role,
          rejectionNotes: [instructions],
          testCommand,
        });
        if (result.outcome !== 'done') throw new Error(`fix worker ended ${result.outcome}`);
        await workspace.commitAll(issue, `Chief Engineer: fix PR #${pr.number}`);
        const files = filesChangedByFix(before, await workspace.diff(issue));
        if (files > MAX_FIX_FILES) throw new Error(`fix touched ${files} files, more than ${MAX_FIX_FILES}; not pushed`);
        await workspace.push(issue);
      } finally {
        await workspace.remove(issue, { force: true }).catch(() => undefined);
      }
    },

    async sendBack(pr, instructions) {
      await github.comment(pr, `**Chief Engineer:** sending this back to the author.\n\n${instructions}`);
    },

    async resetAgent(agentId) {
      await requeue(issueOfAgent(agentId));
    },

    async reassign(agentId, issue, note) {
      const target = issue ?? issueOfAgent(agentId);
      await requeue(target);
      await github.comment(target!, `**Chief Engineer:** requeued for another run: ${note}`);
    },

    async prioritise(issues) {
      // Advisory only: the queue has no priority field yet, so this just records the order for the owner.
      console.log(`Chief Engineer: critical path ${issues.map((n) => `#${n}`).join(', ')}`);
    },

    async needsYou(message, target) {
      if (target !== undefined) {
        await github.addLabels(target, [NEEDS_YOU_LABEL]);
        await github.comment(target, `**Chief Engineer:** ${message}`);
      }
      // The target may be a PR or an issue, so it goes in the summary rather than the issue field.
      const summary = target === undefined ? message : `#${target}: ${message}`;
      await notifier.send({ type: 'needs_you', factory: factoryId, summary });
    },
  };
}

/** Agent ids from the snapshot are `issue-<n>`. */
function issueOfAgent(agentId: string): number | undefined {
  const match = /^issue-(\d+)$/.exec(agentId);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}
