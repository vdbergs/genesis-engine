import { describe, expect, it } from 'vitest';
import { failedTestFiles, loadOnlyFailure } from './check-failure.js';

const ON_TASK_UPDATE = `
 Test Files  212 passed (212)
      Tests  2167 passed (2167)
\u001b[31m⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯\u001b[39m
Error: [vitest-worker]: Timeout calling "onTaskUpdate"
`;

const GIT_TIMEOUTS = `
 FAIL  src/git/worktrees.test.ts > mergeBase: merging local main into an approved branch (integration) > merges a local main that moved on cleanly
Error: Test timed out in 60000ms.
 Test Files  1 failed | 211 passed (212)
`;

const ASSERTION = `
 FAIL  src/world/town.test.ts > town > places six plots
AssertionError: expected 5 to be 6
Expected: 6
Received: 5
Error: Test timed out in 60000ms.
`;

describe('loadOnlyFailure', () => {
  it("counts vitest's onTaskUpdate timeout and test timeouts in files the ticket did not change as load", () => {
    expect(loadOnlyFailure(ON_TASK_UPDATE, ['client/src/world/commuters.ts'])).toBe(true);
    expect(loadOnlyFailure(GIT_TIMEOUTS, ['client/src/world/commuters.ts', 'src/world/town.ts'])).toBe(true);
  });

  it('is not load when a failed test file is one the ticket changed', () => {
    expect(loadOnlyFailure(GIT_TIMEOUTS, ['src/git/worktrees.test.ts'])).toBe(false);
  });

  it('is not load when the code is wrong: a failed expectation, a type error, or no timeout at all', () => {
    expect(loadOnlyFailure(ASSERTION, [])).toBe(false);
    expect(loadOnlyFailure('src/a.ts(3,1): error TS2304: Cannot find name x', [])).toBe(false);
    expect(loadOnlyFailure(' FAIL  src/a.test.ts > a\n Test Files  1 failed', [])).toBe(false);
  });
});

describe('failedTestFiles', () => {
  it('lists the failed test files once, with forward slashes', () => {
    expect(failedTestFiles(`${GIT_TIMEOUTS}\n FAIL  src\\git\\worktrees.test.ts > other`)).toEqual(['src/git/worktrees.test.ts']);
  });
});
