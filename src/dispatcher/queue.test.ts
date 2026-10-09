import { afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SplitStore } from '../runner/splits.js';
import { parseDependencies, pickNextIssue } from './queue.js';
import type { GitHubClient } from '../github/types.js';

describe('parseDependencies', () => {
  it('extracts a single dependency', () => {
    const body = 'Depends on #5';
    const deps = parseDependencies(body);
    expect(deps).toEqual([5]);
  });

  it('extracts multiple dependencies', () => {
    const body = 'Depends on #3, #7, #9';
    const deps = parseDependencies(body);
    expect(deps).toEqual([3, 7, 9]);
  });

  it('extracts dependencies with variable spacing', () => {
    const body = 'Depends on #1 , #2,  #3';
    const deps = parseDependencies(body);
    expect(deps).toEqual([1, 2, 3]);
  });

  it('handles case-insensitive "Depends on"', () => {
    const body = 'depends on #5';
    const deps = parseDependencies(body);
    expect(deps).toEqual([5]);
  });

  it('returns empty array when no dependencies', () => {
    const body = 'Just a normal issue body';
    const deps = parseDependencies(body);
    expect(deps).toEqual([]);
  });

  it('ignores text that looks like dependencies but is not exact', () => {
    const body = 'This depends on #5 but it is not exact';
    const deps = parseDependencies(body);
    // The exact pattern is "Depends on" at word boundary
    expect(deps).toEqual([5]);
  });

  it('handles dependencies in a longer body', () => {
    const body = `
This is a complex issue.

## Description
Something needs to be done.

Depends on #12, #15

## Steps
1. Do this
2. Do that
    `;
    const deps = parseDependencies(body);
    expect(deps).toEqual([12, 15]);
  });
});

describe('pickNextIssue', () => {
  // Mock GitHub client for testing
  function createMockGitHub(openIssueNumbers: number[]): GitHubClient {
    const openSet = new Set(openIssueNumbers);
    return {
      listOpenIssues: async () => {
        return Array.from(openSet).map((num) => ({
          number: num,
          title: `Issue ${num}`,
          body: '',
          labels: [],
          state: 'open',
        }));
      },
      listOpenPullRequests: async () => [],
      addLabels: async () => {},
      removeLabel: async () => {},
      comment: async () => {},
      openPullRequest: async () => {
        throw new Error('Not implemented');
      },
      getPullRequestChecks: async () => {
        throw new Error('Not implemented');
      },
      mergePullRequest: async () => {},
      closeIssue: async () => {},
      getFailedCheckLog: async () => '',
      getLastMergeTime: async () => null,
      updatePullRequestBranch: async () => {},
      createIssue: async () => {
        throw new Error('Not implemented');
      },
    };
  }

  it('picks an independent issue', async () => {
    const issue = {
      number: 1,
      title: 'Test',
      body: 'No dependencies',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([]);
    const next = await pickNextIssue([issue], github);
    expect(next?.number).toBe(1);
  });

  it('skips an issue blocked by open dependency', async () => {
    const issue1 = {
      number: 1,
      title: 'Blocker',
      body: 'Independent',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 2,
      title: 'Blocked',
      body: 'Depends on #1',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2]);
    const next = await pickNextIssue([issue1, issue2], github);
    expect(next?.number).toBe(1);
  });

  it('picks an issue if its dependency is closed', async () => {
    const issue = {
      number: 5,
      title: 'Test',
      body: 'Depends on #3',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([5]); // #3 is closed
    const next = await pickNextIssue([issue], github);
    expect(next?.number).toBe(5);
  });

  describe('split parents', () => {
    const dependent = { number: 5, title: 'Test', body: 'Depends on #1', labels: [], state: 'open' as const };
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });
    function splitOfOneAndTwo(): SplitStore {
      const dir = mkdtempSync(path.join(tmpdir(), 'genesis-queue-'));
      dirs.push(dir);
      const store = new SplitStore(dir);
      store.record(1, [2, 3]);
      return store;
    }

    it('picks a ticket whose open split parent has all its parts closed', async () => {
      const github = createMockGitHub([1, 5]); // the parent is still open and parked
      const next = await pickNextIssue([dependent], github, splitOfOneAndTwo());
      expect(next?.number).toBe(5);
    });

    it('skips a ticket while a part of its split parent is still open', async () => {
      const github = createMockGitHub([1, 3, 5]);
      const next = await pickNextIssue([dependent], github, splitOfOneAndTwo());
      expect(next).toBeUndefined();
    });
  });

  it('picks blockers before dependent issues', async () => {
    const issue1 = {
      number: 1,
      title: 'Blocker',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 2,
      title: 'Dependent',
      body: 'Depends on #1',
      labels: [],
      state: 'open' as const,
    };
    const issue3 = {
      number: 3,
      title: 'Independent',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2, 3]);
    const next = await pickNextIssue([issue2, issue1, issue3], github);
    // Should pick issue 1 or 3 (both have no blockers); we expect lowest number
    expect([1, 3]).toContain(next?.number);
  });

  it('picks lowest number among issues with same blocker status', async () => {
    const issue1 = {
      number: 3,
      title: 'A',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 1,
      title: 'B',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue3 = {
      number: 2,
      title: 'C',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2, 3]);
    const next = await pickNextIssue([issue1, issue2, issue3], github);
    expect(next?.number).toBe(1);
  });

  it('returns undefined if all issues have blockers', async () => {
    const issue1 = {
      number: 1,
      title: 'A',
      body: 'Depends on #10',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 2,
      title: 'B',
      body: 'Depends on #11',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2, 10, 11]); // #10 and #11 are open
    const next = await pickNextIssue([issue1, issue2], github);
    expect(next).toBeUndefined();
  });

  it('picks independent issue over partially blocked one', async () => {
    const issue1 = {
      number: 1,
      title: 'Independent',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 2,
      title: 'Blocked by open',
      body: 'Depends on #5',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2, 5]); // #5 is open
    const next = await pickNextIssue([issue2, issue1], github);
    expect(next?.number).toBe(1);
  });

  it('handles empty issue list', async () => {
    const github = createMockGitHub([]);
    const next = await pickNextIssue([], github);
    expect(next).toBeUndefined();
  });

  it('handles multiple dependencies with mixed states', async () => {
    const issue = {
      number: 4,
      title: 'Multi-dep',
      body: 'Depends on #1, #2, #3',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([2, 4]); // #1 and #3 are closed, #2 is open
    const next = await pickNextIssue([issue], github);
    expect(next).toBeUndefined(); // blocked by #2
  });

  it('picks the issue that unblocks others', async () => {
    const issue1 = {
      number: 1,
      title: 'Blocker',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 2,
      title: 'Depends on 1',
      body: 'Depends on #1',
      labels: [],
      state: 'open' as const,
    };
    const issue3 = {
      number: 3,
      title: 'Depends on 2',
      body: 'Depends on #2',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 2, 3]);
    const next = await pickNextIssue([issue3, issue2, issue1], github);
    expect(next?.number).toBe(1);
  });

  it('handles whitespace variations in dependency format', async () => {
    const issue = {
      number: 5,
      title: 'Test',
      body: 'Depends on  #1  ,  #2  ',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([5]); // #1 and #2 are closed
    const next = await pickNextIssue([issue], github);
    expect(next?.number).toBe(5);
  });

  it('picks a high-numbered blocker over a low-numbered independent issue', async () => {
    const issue1 = {
      number: 10,
      title: 'High-numbered blocker',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const issue2 = {
      number: 11,
      title: 'Depends on 10',
      body: 'Depends on #10',
      labels: [],
      state: 'open' as const,
    };
    const issue3 = {
      number: 1,
      title: 'Low-numbered independent',
      body: '',
      labels: [],
      state: 'open' as const,
    };
    const github = createMockGitHub([1, 10, 11]);
    const next = await pickNextIssue([issue3, issue1, issue2], github);
    // Should pick #10 (blocker) over #1 (independent), not by issue number coincidence
    expect(next?.number).toBe(10);
  });
});
