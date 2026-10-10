import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  RunLoop,
  FakeIssueRunner,
  NEEDS_YOU_LABEL,
  type IssueRunner,
  type CanStartNewIssueFn,
  type IsClaudePausedFn,
} from './loop.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SplitStore } from '../runner/splits.js';
import type { GitHubClient, GitHubIssue } from '../github/types.js';
import type { Event } from '../events/types.js';

describe('RunLoop', () => {
  let mockGitHub: GitHubClient;
  let mockRunner: IssueRunner;
  let canStartNewIssue: CanStartNewIssueFn;
  let isClaudePaused: IsClaudePausedFn;

  beforeEach(() => {
    mockGitHub = {
      listOpenIssues: vi.fn(async () => []),
      listOpenPullRequests: vi.fn(async () => []),
      addLabels: vi.fn(),
      removeLabel: vi.fn(),
      comment: vi.fn(),
      openPullRequest: vi.fn(),
      getPullRequestChecks: vi.fn(),
      mergePullRequest: vi.fn(),
      closeIssue: vi.fn(),
      getFailedCheckLog: vi.fn(),
      getLastMergeTime: vi.fn(),
      updatePullRequestBranch: vi.fn(),
      createIssue: vi.fn(),
    };

    mockRunner = new FakeIssueRunner('success');
    canStartNewIssue = vi.fn(() => true);
    isClaudePaused = vi.fn(() => false);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('tickOnce', () => {
    it('starts nothing when factory is closed', async () => {
      canStartNewIssue = vi.fn(() => false);
      mockRunner = new FakeIssueRunner('success');

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
      });

      await loop.tickOnce();

      expect(mockGitHub.listOpenIssues).not.toHaveBeenCalled();
    });

    it('starts nothing when Claude is paused', async () => {
      isClaudePaused = vi.fn(() => true);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
      });

      await loop.tickOnce();

      expect(mockGitHub.listOpenIssues).not.toHaveBeenCalled();
    });

    it('respects the concurrency cap', async () => {
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      let callCount = 0;

      mockRunner = {
        run: vi.fn(async () => {
          callCount += 1;
          // Simulate work in progress
          await new Promise((resolve) => setTimeout(resolve, 50));
          return 'success' as const;
        }),
      };

      // Realistically, GitHub returns the same open issue every time
      mockGitHub.listOpenIssues = vi.fn(async () => [issue]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1, // Only 1 concurrent
      });

      // First tick: starts the issue
      await loop.tickOnce();
      expect(callCount).toBe(1);

      // Second tick (while first is still running): should not start another
      // because the issue is already in flight
      await loop.tickOnce();
      expect(callCount).toBe(1);

      // Wait for the first to finish
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Third tick: the issue finished (merged); GitHub may still list it as open
      // for a moment, but the loop never picks a merged issue again
      await loop.tickOnce();
      expect(callCount).toBe(1);
    });

    it('overlapping ticks never run past the concurrency cap', async () => {
      const issues: GitHubIssue[] = [1, 2, 3].map((number) => ({
        number,
        title: `Issue ${number}`,
        body: 'Independent',
        labels: [],
        state: 'open',
      }));
      // GitHub is slower than the poll interval, so the next tick starts mid-pick.
      mockGitHub.listOpenIssues = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return issues;
      });
      const run = vi.fn(() => new Promise<'success'>(() => undefined));
      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 2,
      });

      await Promise.all([loop.tickOnce(), loop.tickOnce(), loop.tickOnce()]);
      await loop.tickOnce();
      await loop.tickOnce();

      expect(run).toHaveBeenCalledTimes(2);
    });

    it('handles runner errors without killing the loop', async () => {
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      mockRunner = {
        run: vi.fn(async () => {
          throw new Error('Runner error');
        }) as unknown as IssueRunner['run'],
      };

      mockGitHub.listOpenIssues = vi.fn(async () => [issue]);

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
      });

      // This should not throw
      await loop.tickOnce();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(consoleErrorSpy).toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('processes multiple issues up to concurrency limit', async () => {
      const issue1: GitHubIssue = {
        number: 1,
        title: 'Test 1',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      const issue2: GitHubIssue = {
        number: 2,
        title: 'Test 2',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      let activeCount = 0;
      let maxActive = 0;
      const ranIssueNumbers = new Set<number>();

      mockRunner = {
        run: vi.fn(async (issue: GitHubIssue) => {
          ranIssueNumbers.add(issue.number);
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          await new Promise((resolve) => setTimeout(resolve, 30));
          activeCount -= 1;
          return 'success' as const;
        }),
      };

      // Realistically, GitHub always returns all open issues
      mockGitHub.listOpenIssues = vi.fn(async () => [issue1, issue2]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 2,
      });

      await loop.tickOnce();
      await loop.tickOnce();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(maxActive).toBeLessThanOrEqual(2);
      expect(ranIssueNumbers).toEqual(new Set([1, 2]));
    });

    it('does not pick an issue when there is none available', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => []);

      mockRunner = {
        run: vi.fn(async () => 'success' as const),
      };

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
      });

      await loop.tickOnce();

      expect(mockRunner.run).not.toHaveBeenCalled();
    });

    it('does not re-pick issues already in flight (regression test)', async () => {
      const issue1: GitHubIssue = {
        number: 1,
        title: 'Test 1',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      const issue2: GitHubIssue = {
        number: 2,
        title: 'Test 2',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      const ranIssueNumbers = new Map<number, number>();

      mockRunner = {
        run: vi.fn(async (issue: GitHubIssue) => {
          ranIssueNumbers.set(issue.number, (ranIssueNumbers.get(issue.number) ?? 0) + 1);
          // Simulate work in progress
          await new Promise((resolve) => setTimeout(resolve, 50));
          return 'success' as const;
        }),
      };

      // Realistically, GitHub always returns all open issues, never removes them until they're closed/merged
      mockGitHub.listOpenIssues = vi.fn(async () => [issue1, issue2]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 2,
      });

      // First tick: picks issue #1
      await loop.tickOnce();
      expect(ranIssueNumbers.get(1)).toBe(1);
      expect(ranIssueNumbers.get(2)).toBeUndefined();

      // Second tick: while issue #1 is in flight, should pick issue #2, NOT issue #1 again
      await loop.tickOnce();
      expect(ranIssueNumbers.get(1)).toBe(1); // Still 1, not 2
      expect(ranIssueNumbers.get(2)).toBe(1);

      // Wait for them to finish
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Each issue should have been run exactly once
      expect(ranIssueNumbers.get(1)).toBe(1);
      expect(ranIssueNumbers.get(2)).toBe(1);
    });
  });

  describe('graceful shutdown', () => {
    it('waits for running issues to finish', async () => {
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      let finished = false;

      mockRunner = {
        run: vi.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          finished = true;
          return 'success' as const;
        }),
      };

      mockGitHub.listOpenIssues = vi.fn(async () => [issue]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
        shutdownTimeoutMs: 500,
      });

      await loop.tickOnce();
      expect(finished).toBe(false);

      await loop.stop(500);

      expect(finished).toBe(true);
    });

    it('times out waiting for running issues', async () => {
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      mockRunner = {
        run: vi.fn(async (_, signal: AbortSignal) => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          if (signal.aborted) {
            throw new Error('Aborted');
          }
          return 'success' as const;
        }),
      };

      mockGitHub.listOpenIssues = vi.fn(async () => [issue]);

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
        shutdownTimeoutMs: 100,
      });

      await loop.tickOnce();
      await loop.stop(100);

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Shutdown timeout'),
      );

      consoleWarnSpy.mockRestore();
    });

    it('stops taking new work during shutdown', async () => {
      const issue1: GitHubIssue = {
        number: 1,
        title: 'Test 1',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      const issue2: GitHubIssue = {
        number: 2,
        title: 'Test 2',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      mockRunner = {
        run: vi.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return 'success' as const;
        }),
      };

      mockGitHub.listOpenIssues = vi.fn(async () => [issue1, issue2]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
      });

      // Start processing
      await loop.tickOnce();
      expect(mockRunner.run).toHaveBeenCalledTimes(1);

      // Trigger shutdown (in real code this would be SIGINT/SIGTERM handler)
      const stopPromise = loop.stop();

      // Try to tick again during shutdown (should be no-op)
      await loop.tickOnce();
      await stopPromise;

      // Should not have picked up the second issue during shutdown
      expect(mockRunner.run).toHaveBeenCalledTimes(1);
    });

    it('signals running issues with AbortSignal on shutdown', async () => {
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: 'Independent',
        labels: [],
        state: 'open',
      };

      let receivedSignal: AbortSignal | null = null;

      mockRunner = {
        run: vi.fn(async (_, signal: AbortSignal) => {
          receivedSignal = signal;
          if (signal.aborted) {
            throw new Error('Aborted');
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
          return 'success' as const;
        }),
      };

      mockGitHub.listOpenIssues = vi.fn(async () => [issue]);

      const loop = new RunLoop({
        factoryId: 'test-factory',
        github: mockGitHub,
        runner: mockRunner,
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 10,
        shutdownTimeoutMs: 500,
      });

      await loop.tickOnce();
      expect(receivedSignal).not.toBeNull();
      expect(receivedSignal!.aborted).toBe(false);

      await loop.stop(500);

      expect(receivedSignal!.aborted).toBe(true);
    });
  });

  describe('FakeIssueRunner', () => {
    it('returns the configured outcome', async () => {
      const runner = new FakeIssueRunner('success');
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: '',
        labels: [],
        state: 'open',
      };

      const outcome = await runner.run(issue, new AbortController().signal);
      expect(outcome).toBe('success');
    });

    it('supports failure outcome', async () => {
      const runner = new FakeIssueRunner('failure');
      const issue: GitHubIssue = {
        number: 1,
        title: 'Test',
        body: '',
        labels: [],
        state: 'open',
      };

      const outcome = await runner.run(issue, new AbortController().signal);
      expect(outcome).toBe('failure');
    });
  });
  describe('issue filter and waitForIdle (go-live)', () => {
    const issue = (number: number, labels: string[] = []): GitHubIssue => ({
      number,
      title: `Issue ${number}`,
      body: '',
      labels,
      state: 'open',
    } as unknown as GitHubIssue);

    it('only picks issues that pass the filter', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1), issue(2, ['genesis']), issue(3)]);
      const run = vi.fn(async () => 'success' as const);
      const loop = new RunLoop({
        factoryId: 'f',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1,
        issueFilter: (i) => i.labels.includes('genesis'),
      });

      await loop.tickOnce();
      await loop.waitForIdle(5);

      expect(run).toHaveBeenCalledTimes(1);
      expect((run.mock.calls[0] as unknown as [GitHubIssue])[0].number).toBe(2);
    });

    it('picks nothing when no issue passes the filter', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1), issue(3)]);
      const run = vi.fn(async () => 'success' as const);
      const loop = new RunLoop({
        factoryId: 'f',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1,
        issueFilter: (i) => i.number === 99,
      });

      await loop.tickOnce();
      expect(run).not.toHaveBeenCalled();
    });

    describe('split parent sweep', () => {
      const parent: GitHubIssue = { number: 1, title: 'Parent', body: '', labels: ['genesis:parked', 'needs-you'], state: 'open' };
      let dir: string;
      let splits: SplitStore;
      beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), 'genesis-loop-splits-'));
        splits = new SplitStore(dir);
        splits.record(1, [2, 3]);
      });
      afterEach(() => rmSync(dir, { recursive: true, force: true }));

      function tickWith(open: GitHubIssue[]): Promise<void> {
        mockGitHub.listOpenIssues = vi.fn(async () => open);
        const loop = new RunLoop({
          factoryId: 'f',
          github: mockGitHub,
          runner: new FakeIssueRunner('success'),
          canStartNewIssue,
          isClaudePaused,
          maxConcurrent: 1,
          issueFilter: () => false,
          splits,
        });
        return loop.tickOnce();
      }

      it('closes a stale parked parent whose parts are all closed', async () => {
        await tickWith([parent]);

        expect(mockGitHub.removeLabel).toHaveBeenCalledWith(1, 'genesis:parked');
        expect(mockGitHub.removeLabel).toHaveBeenCalledWith(1, 'needs-you');
        expect(mockGitHub.comment).toHaveBeenCalledWith(1, 'All parts merged: #2, #3');
        expect(mockGitHub.closeIssue).toHaveBeenCalledWith(1);
      });

      it('leaves a parent with an open part alone', async () => {
        await tickWith([parent, issue(3)]);

        expect(mockGitHub.closeIssue).not.toHaveBeenCalled();
        expect(mockGitHub.comment).not.toHaveBeenCalled();
      });
    });

    it('waitForIdle resolves only after the running issue finishes', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(7)]);
      let finish: () => void = () => {};
      const run = vi.fn(() => new Promise<'success'>((resolve) => { finish = () => resolve('success'); }));
      const loop = new RunLoop({ factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1 });

      await loop.tickOnce();
      let idle = false;
      const waiting = loop.waitForIdle(5).then(() => { idle = true; });
      await new Promise((r) => setTimeout(r, 30));
      expect(idle).toBe(false);

      finish();
      await waiting;
      expect(idle).toBe(true);
    });
  });
  describe('needs-you and failure cooldown (unattended running)', () => {
    const issue = (number: number, labels: string[] = []): GitHubIssue =>
      ({ number, title: `Issue ${number}`, body: '', labels, state: 'open' }) as unknown as GitHubIssue;

    it('never picks an issue labelled needs-you', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(113, ['needs-you'])]);
      const run = vi.fn(async () => 'success' as const);
      const loop = new RunLoop({ factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1 });

      await loop.tickOnce();
      expect(run).not.toHaveBeenCalled();
    });

    it('never picks an issue labelled genesis:parked', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(486, ['genesis:parked']), issue(7)]);
      const run = vi.fn(async () => 'success' as const);
      const loop = new RunLoop({ factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 2 });

      await loop.tickOnce();
      await loop.tickOnce();
      await loop.waitForIdle(5);
      expect(run.mock.calls.map((call) => (call as unknown as [GitHubIssue])[0].number)).toEqual([7]);
    });

    describe('parking or closing a running ticket from outside', () => {
      // A runner that waits for its signal, then commits its work on the branch and fails like a stopped run.
      const setup = () => {
        let open = [issue(1), issue(2)];
        mockGitHub.listOpenIssues = vi.fn(async () => open);
        const signals = new Map<number, AbortSignal>();
        const committed: number[] = [];
        const run = async (i: GitHubIssue, signal: AbortSignal) => {
          signals.set(i.number, signal);
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
          committed.push(i.number);
          return 'failure' as const;
        };
        const claims = { ...fakeClaims() };
        const loop = new RunLoop({
          factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 2, claims,
        });
        return { loop, signals, committed, claims, setOpen: (next: GitHubIssue[]) => void (open = next) };
      };

      it('aborts the parked ticket within one tick, commits its work and leaves the other alone', async () => {
        const { loop, signals, committed, claims, setOpen } = setup();
        await loop.tickOnce();
        await loop.tickOnce();
        expect([...signals.keys()].sort()).toEqual([1, 2]);

        setOpen([issue(1, ['genesis:parked']), issue(2)]);
        await loop.tickOnce();

        await vi.waitFor(() => expect(committed).toEqual([1]));
        expect(signals.get(1)!.aborted).toBe(true);
        expect(signals.get(2)!.aborted).toBe(false);
        expect(claims.rows.size).toBe(0);
      });

      it('aborts a closed ticket within one tick', async () => {
        const { loop, signals, committed, claims, setOpen } = setup();
        await loop.tickOnce();
        await loop.tickOnce();

        setOpen([issue(2)]);
        await loop.tickOnce();

        expect(signals.get(2)!.aborted).toBe(false);
        await vi.waitFor(() => expect(committed).toEqual([1]));
        expect(signals.get(1)!.aborted).toBe(true);
        expect(claims.rows.size).toBe(0);
      });
    });

    it('does not re-pick a failed issue until the cooldown passes', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(5)]);
      let clock = 1_000_000;
      const run = vi.fn(async () => 'failure' as const);
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
        retryAfterFailureMs: 60_000, now: () => clock,
      });

      await loop.tickOnce();
      await loop.waitForIdle(5);
      await loop.tickOnce();
      await loop.waitForIdle(5);
      expect(run).toHaveBeenCalledTimes(1);

      clock += 60_001;
      await loop.tickOnce();
      await loop.waitForIdle(5);
      expect(run).toHaveBeenCalledTimes(2);
    });

    /** A claim store that keeps the cooldown rows and a retry time the test sets. */
    const fakeClaims = () => {
      const rows = new Map<number, { failedAt: number; until: number }>();
      const store = {
        retriedAt: undefined as number | undefined,
        rows,
        claim: () => {},
        heartbeat: () => {},
        releaseClaimRow: () => {},
        resetReleaseCount: () => {},
        sweepStaleClaims: () => [] as number[],
        setCooldown: (n: number, failedAt: number, until: number) => void rows.set(n, { failedAt, until }),
        clearCooldown: (n: number) => void rows.delete(n),
        cooldowns: () => [...rows.keys()].map((number) => ({ number })),
        lastOwnerRetryAt: () => store.retriedAt,
      };
      return store;
    };

    const failingLoop = (claims: ReturnType<typeof fakeClaims>, clock: { now: number }) => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(5)]);
      const run = vi.fn(async () => 'failure' as const);
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
        retryAfterFailureMs: 60_000, now: () => clock.now, claims,
      });
      return { loop, run };
    };
    const tickAndWait = async (loop: RunLoop): Promise<void> => {
      await loop.tickOnce();
      await loop.waitForIdle(5);
    };

    it('records the cooldown on the board and keeps the ticket back', async () => {
      const claims = fakeClaims();
      const clock = { now: 1_000_000 };
      const { loop, run } = failingLoop(claims, clock);
      await tickAndWait(loop);
      expect(claims.rows.get(5)).toEqual({ failedAt: 1_000_000, until: 1_060_000 });
      clock.now += 1_000;
      await tickAndWait(loop);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('picks the ticket on the next tick after an owner retry newer than the failure', async () => {
      const claims = fakeClaims();
      const clock = { now: 1_000_000 };
      const { loop, run } = failingLoop(claims, clock);
      await tickAndWait(loop);
      clock.now += 1_000;
      claims.retriedAt = clock.now;
      await tickAndWait(loop);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('keeps the cooldown when the owner retry is older than the failure', async () => {
      const claims = fakeClaims();
      const clock = { now: 1_000_000 };
      claims.retriedAt = 999_000;
      const { loop, run } = failingLoop(claims, clock);
      await tickAndWait(loop);
      clock.now += 1_000;
      await tickAndWait(loop);
      expect(run).toHaveBeenCalledTimes(1);
      expect(claims.rows.has(5)).toBe(true);
    });

    it('picks the ticket once the owner moved it to the Backlog (cooldown row cleared)', async () => {
      const claims = fakeClaims();
      const clock = { now: 1_000_000 };
      const { loop, run } = failingLoop(claims, clock);
      await tickAndWait(loop);
      claims.clearCooldown(5);
      clock.now += 1_000;
      await tickAndWait(loop);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('drops the board row when the cooldown ends by itself', async () => {
      const claims = fakeClaims();
      const clock = { now: 1_000_000 };
      const { loop, run } = failingLoop(claims, clock);
      await tickAndWait(loop);
      clock.now += 60_001;
      await tickAndWait(loop);
      expect(run).toHaveBeenCalledTimes(2);
      expect(claims.rows.get(5)?.failedAt).toBe(clock.now);
    });
  });

  describe('headroom health checks', () => {
    const issue = (number: number): GitHubIssue =>
      ({ number, title: `Issue ${number}`, body: '', labels: [], state: 'open' }) as unknown as GitHubIssue;

    const setup = (healthy: { value: boolean }) => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1)]);
      mockGitHub.createIssue = vi.fn(async () => ({ number: 999 }) as unknown as GitHubIssue);
      mockGitHub.removeLabel = vi.fn(async () => {});
      mockGitHub.closeIssue = vi.fn(async () => {});
      const run = vi.fn(async () => 'success' as const);
      const eventLog = { record: vi.fn() };
      const loop = new RunLoop({
        factoryId: 'f',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1,
        healthCheck: async () => healthy.value,
        eventLog,
      });
      return { loop, run, eventLog };
    };

    it('starts no agent work and emits headroom_down while unhealthy', async () => {
      const { loop, run, eventLog } = setup({ value: false });
      await loop.tickOnce();
      expect(run).not.toHaveBeenCalled();
      expect(eventLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'headroom_down', factory: 'f', consecutiveFailures: 1 }),
      );
    });

    it('healthy→unhealthy→unhealthy→healthy writes one outage start and one end with the duration', async () => {
      const healthy = { value: true };
      let clock = 1_000_000;
      const run = vi.fn(async () => 'success' as const);
      const eventLog = { record: vi.fn() };
      mockGitHub.listOpenIssues = vi.fn(async () => []);
      mockGitHub.createIssue = vi.fn(async () => ({ number: 999 }) as unknown as GitHubIssue);
      mockGitHub.removeLabel = vi.fn(async () => {});
      mockGitHub.closeIssue = vi.fn(async () => {});
      const loop = new RunLoop({
        factoryId: 'f',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1,
        healthCheck: async () => healthy.value,
        eventLog,
        now: () => clock,
      });
      await loop.tickOnce();
      healthy.value = false;
      clock += 1000;
      await loop.tickOnce();
      clock += 5000;
      await loop.tickOnce();
      healthy.value = true;
      clock += 4000;
      await loop.tickOnce();

      const kinds = (kind: string) => eventLog.record.mock.calls.map((c) => c[0]).filter((e) => e.kind === kind);
      expect(kinds('headroom_outage_start')).toEqual([{ kind: 'headroom_outage_start', factory: 'f', timestamp: 1_001_000 }]);
      expect(kinds('headroom_outage_end')).toEqual([
        { kind: 'headroom_outage_end', factory: 'f', durationMs: 9000, timestamp: 1_010_000 },
      ]);
    });

    it('works normally while healthy', async () => {
      const { loop, run, eventLog } = setup({ value: true });
      await loop.tickOnce();
      expect(run).toHaveBeenCalled();
      expect(eventLog.record).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'headroom_down' }));
    });

    it('3 failed checks create exactly one needs-you item; the next pass resolves it', async () => {
      const healthy = { value: false };
      const { loop, run } = setup(healthy);
      for (let i = 0; i < 5; i++) {
        await loop.tickOnce();
      }
      expect(mockGitHub.createIssue).toHaveBeenCalledTimes(1);
      expect(mockGitHub.createIssue).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Headroom down', labels: [NEEDS_YOU_LABEL] }),
      );
      expect(mockGitHub.removeLabel).not.toHaveBeenCalled();

      healthy.value = true;
      await loop.tickOnce();
      expect(mockGitHub.removeLabel).toHaveBeenCalledWith(999, NEEDS_YOU_LABEL);
      expect(mockGitHub.closeIssue).toHaveBeenCalledWith(999);
      expect(run).toHaveBeenCalled();
    });

    it('retries resolving the item next tick when GitHub fails', async () => {
      const healthy = { value: false };
      const { loop } = setup(healthy);
      for (let i = 0; i < 3; i++) await loop.tickOnce();
      healthy.value = true;
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockGitHub.closeIssue = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
      await loop.tickOnce();
      await loop.tickOnce();
      errorSpy.mockRestore();
      expect(mockGitHub.closeIssue).toHaveBeenCalledTimes(2);
      expect(mockGitHub.closeIssue).toHaveBeenLastCalledWith(999);
    });

    it('reuses an open Headroom down item from an earlier run instead of creating another', async () => {
      const healthy = { value: false };
      const { loop } = setup(healthy);
      mockGitHub.listOpenIssues = vi.fn(async () => [{ ...issue(42), title: 'Headroom down' }]);
      for (let i = 0; i < 3; i++) await loop.tickOnce();
      expect(mockGitHub.createIssue).not.toHaveBeenCalled();
      healthy.value = true;
      await loop.tickOnce();
      expect(mockGitHub.closeIssue).toHaveBeenCalledWith(42);
    });

    it('fewer than 3 failures create no needs-you item', async () => {
      const { loop } = setup({ value: false });
      await loop.tickOnce();
      await loop.tickOnce();
      expect(mockGitHub.createIssue).not.toHaveBeenCalled();
    });
  });

  describe('drain', () => {
    const issue = (number: number): GitHubIssue =>
      ({ number, title: `Issue ${number}`, body: '', labels: [], state: 'open' }) as unknown as GitHubIssue;

    afterEach(() => vi.useRealTimers());

    function setup(run: IssueRunner['run'], draining: { value: boolean }, record?: (event: Event) => void) {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1), issue(2)]);
      return new RunLoop({
        ...(record ? { eventLog: { record } } : {}),
        factoryId: 'f',
        github: mockGitHub,
        runner: { run },
        canStartNewIssue,
        isClaudePaused,
        maxConcurrent: 1,
        isDraining: () => draining.value,
      });
    }

    it('picks nothing new while draining, and picks again after a cancel', async () => {
      const run = vi.fn(async () => 'success' as const);
      const draining = { value: true };
      const loop = setup(run, draining);

      await loop.tickOnce();
      expect(mockGitHub.listOpenIssues).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();

      draining.value = false;
      await loop.tickOnce();
      await loop.waitForIdle(1);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('waits for running issues however long they take, then resolves drained', async () => {
      vi.useFakeTimers();
      let finish: () => void = () => undefined;
      const run = vi.fn(
        () => new Promise<'success'>((resolve) => (finish = () => resolve('success'))),
      );
      const draining = { value: false };
      const loop = setup(run, draining);

      let end: string | undefined;
      void loop.start(1000).then((result) => (end = result));
      await vi.advanceTimersByTimeAsync(1000);
      expect(run).toHaveBeenCalledTimes(1);

      draining.value = true;
      expect(loop.drainStatus()).toEqual({ draining: true, tickets: 1 });
      // A day later it is still running, still waited for, and nothing else was picked.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(end).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);

      finish();
      await vi.advanceTimersByTimeAsync(1000);
      expect(end).toBe('drained');
      expect(loop.drainStatus()).toEqual({ draining: true, tickets: 0 });
    });

    it('records drain_started once and drain_finished when the last issue is done', async () => {
      vi.useFakeTimers();
      let finish: () => void = () => undefined;
      const run = vi.fn(
        () => new Promise<'success'>((resolve) => (finish = () => resolve('success'))),
      );
      const draining = { value: false };
      const record = vi.fn();
      const loop = setup(run, draining, record);

      void loop.start(1000);
      await vi.advanceTimersByTimeAsync(1000);
      const drainKinds = (): string[] =>
        record.mock.calls.map(([e]) => e.kind).filter((k) => k.startsWith('drain_'));
      expect(drainKinds()).toEqual([]);

      draining.value = true;
      await vi.advanceTimersByTimeAsync(3000);
      expect(drainKinds()).toEqual(['drain_started']);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'drain_started', factory: 'f', tickets: 1 }));

      finish();
      await vi.advanceTimersByTimeAsync(1000);
      expect(drainKinds()).toEqual(['drain_started', 'drain_finished']);
    });

    describe('time limit', () => {
      const MAX_DRAIN = 45 * 60 * 1000;

      // A runner that waits for its abort signal and then returns failure, like a stopped IssueRunner.
      function stoppable() {
        const stopped: number[] = [];
        const run = vi.fn(
          (i: GitHubIssue, signal: AbortSignal) =>
            new Promise<'failure'>((resolve) =>
              signal.addEventListener('abort', () => {
                stopped.push(i.number);
                resolve('failure');
              }),
            ),
        );
        return { run, stopped };
      }

      function withLimit(run: IssueRunner['run'], draining: { value: boolean }, record?: (event: unknown) => void, noteDrainStopped?: (n: number, m: number) => void) {
        mockGitHub.listOpenIssues = vi.fn(async () => [issue(1), issue(2)]);
        return new RunLoop({
          factoryId: 'f',
          github: mockGitHub,
          runner: { run },
          canStartNewIssue,
          isClaudePaused,
          maxConcurrent: 2,
          isDraining: () => draining.value,
          maxDrainMs: MAX_DRAIN,
          eventLog: record ? ({ record } as never) : undefined,
          claims: noteDrainStopped
            ? ({ noteDrainStopped, claim() {}, heartbeat() {}, releaseClaimRow() {}, resetReleaseCount() {}, sweepStaleClaims: () => [] } as never)
            : undefined,
        });
      }

      it('records drain_stopped for each ticket it stops, without cooling them down', async () => {
        vi.useFakeTimers();
        const { run } = stoppable();
        const draining = { value: false };
        const record = vi.fn();
        const note = vi.fn();
        const loop = withLimit(run, draining, record, note);

        let end: string | undefined;
        void loop.start(1000).then((result) => (end = result));
        await vi.advanceTimersByTimeAsync(3000);
        draining.value = true;
        await vi.advanceTimersByTimeAsync(MAX_DRAIN + 2000);

        expect(note.mock.calls.map(([n]) => n).sort()).toEqual([1, 2]);
        expect(note).toHaveBeenCalledWith(1, 45);
        const stoppedEvents = record.mock.calls.map(([e]) => e).filter((e) => e.kind === 'drain_stopped');
        expect(stoppedEvents.map((e) => e.ticket).sort()).toEqual([1, 2]);
        expect(stoppedEvents[0]).toMatchObject({ factory: 'f', minutes: 45 });
        expect(end).toBe('drained');

        // Not cooled down: with the drain over, both are picked again at once.
        draining.value = false;
        await loop.tickOnce();
        await loop.tickOnce();
        expect(run).toHaveBeenCalledTimes(4);
        loop.stopRemaining();
      });

      it('keeps waiting before the limit, then stops the remaining tickets and resolves drained', async () => {
        vi.useFakeTimers();
        const { run, stopped } = stoppable();
        const draining = { value: false };
        const loop = withLimit(run, draining);

        let end: string | undefined;
        void loop.start(1000).then((result) => (end = result));
        await vi.advanceTimersByTimeAsync(3000);
        expect(run).toHaveBeenCalledTimes(2);

        draining.value = true;
        await vi.advanceTimersByTimeAsync(2000); // the first tick that sees the drain starts the clock
        await vi.advanceTimersByTimeAsync(MAX_DRAIN - 5000);
        expect(end).toBeUndefined();
        expect(stopped).toEqual([]);

        await vi.advanceTimersByTimeAsync(5000);
        expect(stopped.sort()).toEqual([1, 2]);
        expect(end).toBe('drained');
        expect(loop.drainStatus()).toEqual({ draining: true, tickets: 0 });
      });

      it('does not cool the stopped tickets down', async () => {
        const { run } = stoppable();
        const draining = { value: false };
        const loop = withLimit(run, draining);

        await loop.tickOnce();
        await loop.tickOnce();
        expect(run).toHaveBeenCalledTimes(2);
        loop.stopRemaining();
        await loop.waitForIdle(1);

        await loop.tickOnce();
        await loop.tickOnce();
        expect(run).toHaveBeenCalledTimes(4);
        loop.stopRemaining();
        await loop.waitForIdle(1);
      });

      it('stopRemaining on its own leaves the loop running and picking', async () => {
        vi.useFakeTimers();
        const { run, stopped } = stoppable();
        const loop = withLimit(run, { value: false });

        let end: string | undefined;
        void loop.start(1000).then((result) => (end = result));
        await vi.advanceTimersByTimeAsync(3000);
        loop.stopRemaining();
        await vi.advanceTimersByTimeAsync(3000);

        expect(stopped).toContain(1);
        expect(end).toBeUndefined();
        expect(run.mock.calls.length).toBeGreaterThan(2);
        const stopping = loop.stop();
        await vi.advanceTimersByTimeAsync(1000);
        await stopping;
      });
    });

    it('keeps running when the drain is cancelled before the issues finish', async () => {
      vi.useFakeTimers();
      const run = vi.fn(async () => 'success' as const);
      const draining = { value: false };
      const loop = setup(run, draining);

      let end: string | undefined;
      void loop.start(1000).then((result) => (end = result));
      draining.value = true;
      draining.value = false;
      await vi.advanceTimersByTimeAsync(3000);
      expect(end).toBeUndefined();
      expect(run).toHaveBeenCalled();
      await loop.stop();
    });
  });

  describe('claims', () => {
    const issue = (number: number): GitHubIssue =>
      ({ number, title: `Issue ${number}`, body: '', labels: [], state: 'open' }) as unknown as GitHubIssue;
    const fakeClaims = () => ({
      claim: vi.fn(),
      heartbeat: vi.fn(),
      releaseClaimRow: vi.fn(),
      resetReleaseCount: vi.fn(),
      sweepStaleClaims: vi.fn((): number[] => []),
    });

    it('sweeps stale claims each tick, claims what it starts and clears the claim on success', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1)]);
      const claims = fakeClaims();
      const run = vi.fn(async () => 'success' as const);
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
        claims, claimTimeoutMs: 60_000, workerId: 'w1',
      });

      await loop.tickOnce();
      await loop.waitForIdle(5);
      await loop.stop();

      expect(claims.sweepStaleClaims).toHaveBeenCalledWith(60_000);
      expect(claims.claim).toHaveBeenCalledWith(1, 'w1');
      expect(claims.releaseClaimRow).toHaveBeenCalledWith(1);
      expect(claims.resetReleaseCount).toHaveBeenCalledWith(1);
    });

    it('sweeps the archive each tick with archiveAfterMs, and a failed sweep does not stop the tick', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => []);
      const sweepArchive = vi.fn((): number[] => {
        throw new Error('db locked');
      });
      const claims = { ...fakeClaims(), sweepArchive };
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run: vi.fn() }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
        claims, claimTimeoutMs: 60_000, archiveAfterMs: 7_200_000,
      });

      await loop.tickOnce();
      await loop.stop();

      expect(sweepArchive).toHaveBeenCalledWith(7_200_000);
      expect(claims.sweepStaleClaims).toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith('Archive sweep failed:', expect.any(Error));
      error.mockRestore();
    });

    it('heartbeats a running issue while it shows activity, and stops when it goes silent', async () => {
      vi.useFakeTimers();
      try {
        mockGitHub.listOpenIssues = vi.fn(async () => [issue(1)]);
        const claims = fakeClaims();
        const run = vi.fn(() => new Promise<'success'>(() => {}));
        let active = true;
        const loop = new RunLoop({
          factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
          claims, claimTimeoutMs: 60_000, lastActivity: () => (active ? Date.now() : 0),
        });

        await loop.tickOnce();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(claims.heartbeat).toHaveBeenCalledWith(1);
        const beats = claims.heartbeat.mock.calls.length;
        expect(beats).toBeGreaterThanOrEqual(3);

        active = false;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(claims.heartbeat.mock.calls.length).toBe(beats);
        await loop.stop(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('aborts an in-flight issue whose claim was released, without cooling it down', async () => {
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1)]);
      const claims = fakeClaims();
      const signals: Array<AbortSignal | undefined> = [];
      const run = vi.fn((_issue: GitHubIssue, s?: AbortSignal) => {
        signals.push(s);
        return new Promise<'success'>((_resolve, reject) => s?.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused, maxConcurrent: 1,
        claims, claimTimeoutMs: 60_000,
      });

      await loop.tickOnce();
      claims.sweepStaleClaims.mockReturnValue([1]);
      await loop.tickOnce();

      expect(signals[0]?.aborted).toBe(true);
      expect(claims.releaseClaimRow).not.toHaveBeenCalled();
      // the released ticket is back in the queue, so the same tick picks it up again
      expect(run).toHaveBeenCalledTimes(2);
      await loop.stop(0);
    });
  });

  describe('serialising overlapping tickets', () => {
    const issue = (number: number): GitHubIssue =>
      ({ number, title: `Issue ${number}`, body: '', labels: [], state: 'open' }) as unknown as GitHubIssue;
    // Claims in memory, with each ticket's planned files.
    const overlapClaims = (planned: Record<number, string[]>) => {
      const held = new Set<number>();
      const holds: Array<[number, number]> = [];
      return {
        holds,
        claim: vi.fn((n: number) => void held.add(n)),
        heartbeat: vi.fn(),
        releaseClaimRow: vi.fn((n: number) => void held.delete(n)),
        resetReleaseCount: vi.fn(),
        sweepStaleClaims: vi.fn((): number[] => []),
        overlappingClaim: vi.fn((n: number): { number: number; paths: string[] } | undefined => {
          for (const other of held) {
            if (other === n) continue;
            const paths = (planned[other] ?? []).filter((p) => (planned[n] ?? []).includes(p));
            if (paths.length > 0) return { number: other, paths };
          }
          return undefined;
        }),
        holdTicket: vi.fn((n: number, blocker: number) => void holds.push([n, blocker])),
      };
    };
    const setup = (
      claims: ReturnType<typeof overlapClaims>,
      issues: GitHubIssue[],
      extra: { serialiseOverlaps?: boolean; maxConcurrent?: number; eventLog?: { record: ReturnType<typeof vi.fn> } } = {},
    ) => {
      mockGitHub.listOpenIssues = vi.fn(async () => issues);
      const resolvers = new Map<number, (outcome: 'success' | 'failure') => void>();
      const run = vi.fn(
        (i: GitHubIssue) => new Promise<'success' | 'failure'>((resolve) => resolvers.set(i.number, resolve)),
      );
      const loop = new RunLoop({
        factoryId: 'f', github: mockGitHub, runner: { run }, canStartNewIssue, isClaudePaused,
        maxConcurrent: extra.maxConcurrent ?? 3, serialiseOverlaps: extra.serialiseOverlaps, claims, eventLog: extra.eventLog,
      });
      return { loop, run, resolvers };
    };
    const started = (run: { mock: { calls: unknown[][] } }): number[] =>
      run.mock.calls.map((c) => (c[0] as GitHubIssue).number);

    it('holds the second ticket with a note naming the first', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const { loop, run } = setup(claims, [issue(1), issue(2)]);

      await loop.tickOnce();
      await loop.tickOnce();

      expect(started(run)).toEqual([1]);
      expect(claims.holds).toEqual([[2, 1]]);
      await loop.stop(0);
    });

    it('claims tickets with no shared paths at once', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/b.ts'] });
      const { loop, run } = setup(claims, [issue(1), issue(2)]);

      await loop.tickOnce();
      await loop.tickOnce();

      expect(started(run)).toEqual([1, 2]);
      expect(claims.holds).toEqual([]);
      await loop.stop(0);
    });

    it.each(['success', 'failure'] as const)('starts the held ticket after the blocker ends with %s', async (outcome) => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const { loop, run, resolvers } = setup(claims, [issue(1), issue(2)]);
      await loop.tickOnce();
      await loop.tickOnce();
      expect(started(run)).toEqual([1]);

      resolvers.get(1)!(outcome);
      await vi.waitFor(() => expect(claims.releaseClaimRow).toHaveBeenCalledWith(1));
      await loop.tickOnce();

      expect(started(run)).toEqual([1, 2]);
      await loop.stop(0);
    });

    it('claims overlapping tickets as before when the switch is off', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const { loop, run } = setup(claims, [issue(1), issue(2)], { serialiseOverlaps: false });

      await loop.tickOnce();
      await loop.tickOnce();

      expect(started(run)).toEqual([1, 2]);
      expect(claims.overlappingClaim).not.toHaveBeenCalled();
      await loop.stop(0);
    });

    it('does not let a held ticket stall the queue or take a slot', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'], 3: ['src/c.ts'] });
      const { loop, run } = setup(claims, [issue(1)], { maxConcurrent: 2 });
      await loop.tickOnce();
      // 2 ranks before 3 (lower number) but is held by 1
      mockGitHub.listOpenIssues = vi.fn(async () => [issue(1), issue(2), issue(3)]);

      await loop.tickOnce();

      expect(started(run)).toEqual([1, 3]);
      expect(loop.inFlight().map((f) => f.issue)).toEqual([1, 3]);
      expect(claims.claim).not.toHaveBeenCalledWith(2, expect.anything());
      await loop.stop(0);
    });

    const heldKinds = (eventLog: { record: ReturnType<typeof vi.fn> }) =>
      eventLog.record.mock.calls
        .map((c) => c[0] as { kind: string })
        .filter((e) => e.kind === 'ticket_held' || e.kind === 'ticket_released');

    it('writes ticket_held with the blocking ticket once, however many ticks hold it', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const eventLog = { record: vi.fn() };
      const { loop } = setup(claims, [issue(1), issue(2)], { eventLog });

      await loop.tickOnce();
      await loop.tickOnce();
      await loop.tickOnce();

      expect(heldKinds(eventLog)).toEqual([expect.objectContaining({ kind: 'ticket_held', factory: 'f', ticket: 2, blocker: 1 })]);
      await loop.stop(0);
    });

    it('writes no ticket_held when the switch is off', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const eventLog = { record: vi.fn() };
      const { loop } = setup(claims, [issue(1), issue(2)], { serialiseOverlaps: false, eventLog });

      await loop.tickOnce();
      await loop.tickOnce();

      expect(heldKinds(eventLog)).toEqual([]);
      await loop.stop(0);
    });

    it('writes ticket_released once when the blocking ticket finishes', async () => {
      const claims = overlapClaims({ 1: ['src/a.ts'], 2: ['src/a.ts'] });
      const eventLog = { record: vi.fn() };
      const { loop, resolvers } = setup(claims, [issue(1), issue(2)], { eventLog });
      await loop.tickOnce();
      await loop.tickOnce();

      resolvers.get(1)!('success');
      await vi.waitFor(() => expect(claims.releaseClaimRow).toHaveBeenCalledWith(1));
      await loop.tickOnce();
      await loop.tickOnce();

      expect(heldKinds(eventLog).map((e) => e.kind)).toEqual(['ticket_held', 'ticket_released']);
      expect(heldKinds(eventLog)[1]).toEqual(expect.objectContaining({ ticket: 2, factory: 'f' }));
      await loop.stop(0);
    });

    it('runs the ticket when the overlap check fails', async () => {
      const claims = overlapClaims({});
      claims.overlappingClaim.mockImplementation(() => {
        throw new Error('db locked');
      });
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { loop, run } = setup(claims, [issue(1)]);

      await loop.tickOnce();

      expect(started(run)).toEqual([1]);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
      await loop.stop(0);
    });
  });
});
