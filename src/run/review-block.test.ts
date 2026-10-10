/**
 * A ticket with an open (blocking) review request is not started by the scheduler until the
 * owner answers; the answer returns it to the backlog and reaches the next round's worker.
 * Wired as `genesis run` does: a real local board, a ReviewStore that moves the ticket back on
 * a blocking answer, and the real RunLoop; the issue runner is `runIssue` with a fake worker.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalBoard } from '../board/index.js';
import { moveTicket } from '../board/owner.js';
import { testConfig } from '../config/test-config.js';
import { FakeGitHub } from '../github/fake.js';
import type { GitHubIssue } from '../github/types.js';
import { branchForIssue, type BaseMergeResult, type BaseRebaseResult, type CreatedWorktree } from '../git/worktrees.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ReviewStore } from '../review/index.js';
import type { RunWorkerParams, WorkerResult } from '../roles/worker.js';
import { runIssue, type IssueWorkspace } from '../runner/issueRunner.js';
import { NEEDS_YOU_LABEL, RunLoop, type IssueRunner } from './loop.js';

/** Real temp directories for the worktrees, scripted commits and a fixed diff. */
class FakeWorkspace implements IssueWorkspace {
  readonly root = mkdtempSync(path.join(tmpdir(), 'genesis-review-block-ws-'));

  async ensureBranch(): Promise<void> {}

  async create(issueNumber: number): Promise<CreatedWorktree> {
    const dir = path.join(this.root, `issue-${issueNumber}`);
    mkdirSync(dir);
    return { issueNumber, branch: branchForIssue(issueNumber), path: dir };
  }

  async commitAll(): Promise<{ committed: boolean; commit: string | null }> {
    return { committed: true, commit: 'sha1' };
  }

  async push(): Promise<void> {}

  async diff(): Promise<string> {
    return ['diff --git a/src/fix.ts b/src/fix.ts', '--- a/src/fix.ts', '+++ b/src/fix.ts', '@@ -1 +1 @@', '-export const fixed = false;', '+export const fixed = true;', ''].join('\n');
  }

  async mergeBase(): Promise<BaseMergeResult> {
    return { status: 'clean', conflicted: [], regenerated: [], detail: 'merged main cleanly' };
  }

  async rebaseOnBase(): Promise<BaseRebaseResult> {
    return { status: 'unchanged', conflicted: [], branchBefore: 'b1', branchAfter: 'b1', baseBefore: 'm2', mainCommit: 'm2', detail: 'already on main' };
  }

  async remove(issueNumber: number): Promise<void> {
    rmSync(path.join(this.root, `issue-${issueNumber}`), { recursive: true, force: true });
  }
}

const verdict = (v: 'approve' | 'reject'): ReturnType<typeof createFakeResponse> => createFakeResponse({ text: JSON.stringify({ verdict: v, notes: [] }) });

describe('review request blocking', () => {
  let stateDir: string;
  let board: LocalBoard;
  let reviews: ReviewStore;
  let workspace: FakeWorkspace;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), 'genesis-review-block-'));
    workspace = new FakeWorkspace();
    board = new LocalBoard({ dbPath: path.join(stateDir, 'board.db'), repoRoot: stateDir });
    // As in `genesis run`: a blocking answer puts the ticket back in the backlog.
    reviews = new ReviewStore({
      board,
      dir: path.join(stateDir, 'reviews'),
      onBlockingAnswered: (ticket) => void moveTicket(board, ticket, 'backlog', { signedOff: true }),
    });
  });

  afterEach(() => {
    board.close();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(workspace.root, { recursive: true, force: true });
  });

  /** A ticket whose worker left a blocking review request, so it waits in Needs you. */
  const blockedTicket = (): number => {
    const ticket = board.addTicket({ title: 'Header' }).number;
    reviews.create({ ticket, fromRole: 'worker', fromModel: 'muse', title: 'Header', question: 'Readable?', blocking: true });
    board.setLabels(ticket, [NEEDS_YOU_LABEL]);
    return ticket;
  };

  const loopWith = (runner: IssueRunner): RunLoop =>
    new RunLoop({ factoryId: 'f1', github: board, runner, canStartNewIssue: () => true, isClaudePaused: () => false, maxConcurrent: 2 });

  it('skips a ticket with an open review request even with a free slot', async () => {
    const blocked = blockedTicket();
    const free = board.addTicket({ title: 'Footer' }).number;
    const started: number[] = [];
    const loop = loopWith({ run: vi.fn(async (issue: GitHubIssue) => (started.push(issue.number), 'success' as const)) });

    await loop.tickOnce();
    await loop.waitForIdle();
    await loop.tickOnce();
    await loop.waitForIdle();

    expect(started).toContain(free);
    expect(started).not.toContain(blocked);
    expect(reviews.listOpen()).toHaveLength(1);
  });

  it("picks the ticket up on the next tick after the answer, and the round's worker gets the answer", async () => {
    const ticket = blockedTicket();
    const github = new FakeGitHub({ issues: [{ title: 'Header', body: 'Make the header readable' }] });
    const provider = new FakeProvider();
    provider.enqueueMany(Array.from({ length: 30 }, () => verdict('approve')));
    const rounds: RunWorkerParams[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });
    const run = vi.fn(async (issue: GitHubIssue) => {
      const result = await runIssue({
        issue, config: testConfig(), github, provider, worktreeManager: workspace, testCommand: 'node', checkPollMs: 1, checkTimeoutMs: 1000, worker, reviews,
      });
      return result.outcome === 'merged' ? ('success' as const) : ('failure' as const);
    });
    const loop = loopWith({ run });

    await loop.tickOnce();
    await loop.waitForIdle();
    expect(run).not.toHaveBeenCalled();

    reviews.answer(reviews.listOpen()[0]!.id, { decision: 'changes', note: 'Bigger text' });
    expect(board.get(ticket)!.labels).not.toContain(NEEDS_YOU_LABEL);

    await loop.tickOnce();
    await loop.waitForIdle();

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].number).toBe(ticket);
    expect(rounds[0]?.rejectionNotes).toContain("Owner review of 'Header': changes requested: Bigger text");
  });
});
