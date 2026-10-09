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
import { conflictNote, STATE_LABELS } from '../runner/issueRunner.js';
import { MAX_FIX_FILES, type ChiefEngineerActions, type KnownFix, type PrState } from './index.js';
import { issueOfPr, NEEDS_YOU_LABEL, QA_LABELS } from './snapshot.js';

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
  /** True when the run loop is working this issue; the fix and requeue then stand aside. */
  isActive: (issue: number) => boolean;
  /**
   * Issues a fix is working now. The run loop's issue filter skips them; the
   * fix checks `isActive` and reserves with no await between, so the loop and
   * the fix cannot both take an issue. Required: it must be the set the run
   * loop's filter reads, or the guard does nothing.
   */
  reserved: Set<number>;
  /** Where advisory lines go; defaults to the console like the rest of `genesis run`. */
  log?: (line: string) => void;
  /** True on the local board: the branch is brought up to date by the worker merging the local main. */
  local?: boolean;
  /** Where the one drift requeue per ticket is counted and saved (the local board). */
  driftRequeues?: { recordDriftRequeue(issue: number): void };
}

/** Labels that mean Genesis is working an issue; clearing them requeues it. */
const GENESIS_LABELS = [
  STATE_LABELS.planning,
  STATE_LABELS.planReview,
  STATE_LABELS.working,
  STATE_LABELS.review,
  STATE_LABELS.critic,
  STATE_LABELS.qa,
  STATE_LABELS.approved,
];

/** A unified diff split per file, keyed by its `diff --git` header. */
function diffByFile(diff: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const chunk of diff.split(/^(?=diff --git )/m)) {
    if (chunk.startsWith('diff --git ')) files.set(chunk.slice(0, chunk.indexOf('\n')), chunk);
  }
  return files;
}

/**
 * Files the fix changed: those whose diff against the base differs before and
 * after. Both sides count, so a file the fix reverts to the base (gone from the
 * after diff) is still a changed file.
 */
export function filesChangedByFix(before: string, after: string): number {
  const old = diffByFile(before);
  const now = diffByFile(after);
  let changed = 0;
  for (const header of new Set([...old.keys(), ...now.keys()])) if (old.get(header) !== now.get(header)) changed++;
  return changed;
}

/**
 * The playbook's known fixes for an operational problem on a ticket, in the order to try them.
 * The Foreman does the same two steps on its own (stops a process holding the worktree folder,
 * clears stale stage labels); these are for when the Chief Engineer meets the problem first.
 * `stopHolders` returns how many processes it stopped: stopping none is not a fix, so the plain
 * requeue is tried next; stopping some is followed by the requeue, since a freed folder alone moves nothing.
 */
export function knownFixes(
  issue: number,
  steps: { stopHolders?: (issue: number) => Promise<number>; requeue: (issue: number) => Promise<void> },
): KnownFix[] {
  const fixes: KnownFix[] = [];
  if (steps.stopHolders) {
    const stop = steps.stopHolders;
    fixes.push({
      name: `stop the process holding the folder of #${issue} and requeue it`,
      run: async () => {
        if ((await stop(issue)) === 0) return false;
        await steps.requeue(issue);
        return true;
      },
    });
  }
  fixes.push({
    name: `clear the stage labels of #${issue} and requeue it`,
    run: async () => {
      await steps.requeue(issue);
      return true;
    },
  });
  return fixes;
}

export function createChiefEngineerActions(options: ChiefEngineerActionsOptions): ChiefEngineerActions {
  const {
    github,
    notifier,
    factoryId,
    workspace,
    worker,
    provider,
    role,
    testCommand,
    isActive,
    reserved,
    log = console.log,
    local = false,
    driftRequeues,
  } = options;

  /** Refuse a requeue while a live worker or fix has the issue (nothing here can stop it). */
  const assertIdle = (issue: number): void => {
    if (isActive(issue)) throw new Error(`issue #${issue} is still being worked by the run loop; not requeueing it`);
    if (reserved.has(issue)) throw new Error(`issue #${issue} is being fixed; not requeueing it`);
  };

  /** Refuse a requeue that would start duplicate work: {@link assertIdle}, or an open PR for the issue. */
  const assertRequeueable = async (issue: number): Promise<void> => {
    assertIdle(issue);
    const open = (await github.listOpenPullRequests()).find((pr) => issueOfPr(pr) === issue);
    if (open) throw new Error(`issue #${issue} has open PR #${open.number}; not requeueing it`);
  };

  /** The issue to requeue, once it is safe to. */
  const requeueTarget = async (issue: number | undefined): Promise<number> => {
    if (issue === undefined) throw new Error('no issue to requeue');
    await assertRequeueable(issue);
    return issue;
  };

  const requeue = async (issue: number): Promise<void> => {
    // removeLabel resolves when the label is absent (a 404 on an existing issue), so this clears whatever is there.
    for (const label of GENESIS_LABELS) await github.removeLabel(issue, label);
  };

  const fixInWorktree = async (pr: PrState, issue: number, instructions: string): Promise<void> => {
    // Throws when the worktree exists, before the try, so we never remove one we did not create.
    // Git is the last guard: `worktree add` refuses a branch already checked out elsewhere.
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
      const { committed } = await workspace.commitAll(issue, `Chief Engineer: fix PR #${pr.number}`);
      if (!committed) throw new Error('fix worker changed nothing; nothing pushed');
      const files = filesChangedByFix(before, await workspace.diff(issue));
      if (files > MAX_FIX_FILES) throw new Error(`fix touched ${files} files, more than ${MAX_FIX_FILES}; not pushed`);
      await workspace.push(issue);
    } finally {
      // A stale worktree makes the next create() for this issue throw, so say so rather than swallow it.
      await workspace.remove(issue, { force: true }).catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        log(`Chief Engineer: could not remove the worktree for issue #${issue}; remove it by hand: ${reason}`);
      });
    }
  };

  return {
    // Genesis reviews inside the issue run, so re-running review means handing the
    // issue back to the run loop: it resumes on the issue's branch, reuses the open
    // PR and runs the reviewer and critic again. The PR is expected here, so this
    // skips the open-PR check a plain requeue makes.
    async requeueQa(pr) {
      const issue = (await github.listOpenPullRequests()).find((open) => open.number === pr);
      const target = issue === undefined ? undefined : issueOfPr(issue);
      if (target === undefined) throw new Error(`PR #${pr} has no issue to re-review`);
      if (isActive(target)) throw new Error(`issue #${target} is being worked by the run loop; it reviews on its own`);
      if (reserved.has(target)) throw new Error(`issue #${target} is being fixed; not requeueing it`);
      for (const label of Object.values(QA_LABELS)) await github.removeLabel(pr, label);
      await requeue(target);
    },

    async updateBranch(pr) {
      if (local) {
        // The local board cannot update a branch; the worker merges the local main. Hand the issue
        // back to the run loop so a worker runs again, as requeueQa does; the cooldown stops repeats.
        const open = (await github.listOpenPullRequests()).find((candidate) => candidate.number === pr);
        const target = open === undefined ? undefined : issueOfPr(open);
        if (open === undefined || target === undefined) throw new Error(`PR #${pr} has no issue to send back`);
        if (isActive(target)) throw new Error(`issue #${target} is being worked by the run loop; not requeueing it`);
        if (reserved.has(target)) throw new Error(`issue #${target} is being fixed; not requeueing it`);
        await github.comment(pr, `**Chief Engineer:** ${conflictNote(pr,open.base || 'main', true)}`);
        for (const label of Object.values(QA_LABELS)) await github.removeLabel(pr, label);
        await requeue(target);
        return;
      }
      await github.updatePullRequestBranch(pr);
    },

    // The open PR is what a drift revert replaces, so this skips the open-PR check a plain
    // requeue makes: close it, put the branch back on main, hand the issue to the run loop.
    // The count is saved last, so a failed attempt does not use up the one retry.
    async requeueFresh(pr) {
      const issue = pr.issue;
      if (issue === undefined) throw new Error(`PR #${pr.number} has no issue to requeue`);
      if (pr.branch !== `genesis/issue-${issue}`) throw new Error(`PR #${pr.number} is on ${pr.branch}, not genesis/issue-${issue}; not requeueing it`);
      if (!workspace.resetBranchToBase) throw new Error('the workspace cannot reset a branch to main');
      if (!driftRequeues) throw new Error('no place to save the drift requeue count');
      assertIdle(issue);
      await github.comment(pr.number, '**Chief Engineer:** CI broke from drift. Closing this PR and retrying the ticket once on a fresh branch from main.');
      await github.closeIssue(pr.number);
      await workspace.remove(issue, { force: true }).catch(() => undefined);
      await workspace.resetBranchToBase(issue);
      await requeue(issue);
      driftRequeues.recordDriftRequeue(issue);
    },

    async fix(pr, instructions) {
      if (pr.issue === undefined) throw new Error(`PR #${pr.number} has no issue to work in a worktree`);
      const issue = pr.issue;
      // The worktree and branch are keyed by the issue; pushing there only helps if that is the PR's branch.
      if (pr.branch !== `genesis/issue-${issue}`) {
        throw new Error(`PR #${pr.number} is on ${pr.branch}, not genesis/issue-${issue}; cannot fix it in place`);
      }
      if (isActive(issue)) throw new Error(`issue #${issue} is being worked by the run loop; not touching its worktree`);
      if (reserved.has(issue)) throw new Error(`issue #${issue} is already being fixed`);
      reserved.add(issue);
      try {
        await fixInWorktree(pr, issue, instructions);
      } finally {
        reserved.delete(issue);
      }
    },

    // The send-back is the PR comment with the findings, as #113 asks: the author
    // (the worker's next round, or a person) reads it there. No labels change, so
    // the PR stays in review rather than being requeued from scratch.
    async sendBack(pr, instructions) {
      await github.comment(pr, `**Chief Engineer:** sending this back to the author.\n\n${instructions}`);
    },

    async resetAgent(agentId) {
      await requeue(await requeueTarget(issueOfAgent(agentId)));
    },

    // Comment first: if it fails nothing has changed, so a retry starts clean
    // rather than leaving a requeued issue with no explanation.
    async reassign(agentId, issue, note) {
      const target = await requeueTarget(issue ?? issueOfAgent(agentId));
      await github.comment(target, `**Chief Engineer:** requeued for another run: ${note}`);
      await requeue(target);
    },

    async prioritise(issues) {
      // Advisory only: the queue has no priority field yet, so this just records the order for the owner.
      log(`Chief Engineer: critical path ${issues.map((n) => `#${n}`).join(', ')}`);
    },

    async needsYou(message, target, reason) {
      if (target !== undefined) {
        await github.addLabels(target, [NEEDS_YOU_LABEL]);
        await github.comment(target, `**Chief Engineer:** ${message}`);
      }
      // The target may be a PR or an issue, so it goes in the summary rather than the issue field.
      const summary = target === undefined ? message : `#${target}: ${message}`;
      await notifier.send({ type: 'needs_you', factory: factoryId, summary, reason });
    },
  };
}

/** Agent ids from the snapshot are `issue-<n>`. */
function issueOfAgent(agentId: string): number | undefined {
  const match = /^issue-(\d+)$/.exec(agentId);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}
