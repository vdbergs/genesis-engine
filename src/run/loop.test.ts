import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  RunLoop,
  FakeIssueRunner,
  type IssueRunner,
  type CanStartNewIssueFn,
  type IsClaudePausedFn,
} from './loop.js';
import type { GitHubClient, GitHubIssue } from '../github/types.js';

describe('RunLoop', () => {
  let mockGitHub: GitHubClient;
  let mockRunner: IssueRunner;
  let canStartNewIssue: CanStartNewIssueFn;
  let isClaudePaused: IsClaudePausedFn;

  beforeEach(() => {
    mockGitHub = {
      listOpenIssues: vi.fn(async () => []),
      addLabels: vi.fn(),
      removeLabel: vi.fn(),
      comment: vi.fn(),
      openPullRequest: vi.fn(),
      getPullRequestChecks: vi.fn(),
      mergePullRequest: vi.fn(),
      closeIssue: vi.fn(),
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
      const pickedIssues = new Set<number>();

      mockRunner = {
        run: vi.fn(async () => {
          callCount += 1;
          // Simulate work in progress
          await new Promise((resolve) => setTimeout(resolve, 50));
          return 'success' as const;
        }),
      };

      // After an issue is picked, don't return it again (simulating real queue behavior)
      mockGitHub.listOpenIssues = vi.fn(async () => {
        if (pickedIssues.has(issue.number)) {
          return [];
        }
        return [issue];
      });

      // Track which issues were picked
      const originalRun = mockRunner.run.bind(mockRunner);
      mockRunner.run = vi.fn(async (issue: GitHubIssue, signal: AbortSignal) => {
        pickedIssues.add(issue.number);
        return originalRun(issue, signal);
      });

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
      await loop.tickOnce();
      expect(callCount).toBe(1);

      // Wait for the first to finish
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Third tick: queue is now empty
      await loop.tickOnce();
      expect(callCount).toBe(1); // Still 1 because issue was already picked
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

      mockRunner = {
        run: vi.fn(async () => {
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          await new Promise((resolve) => setTimeout(resolve, 30));
          activeCount -= 1;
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
        maxConcurrent: 2,
      });

      await loop.tickOnce();
      await loop.tickOnce();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(maxActive).toBeLessThanOrEqual(2);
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
});
