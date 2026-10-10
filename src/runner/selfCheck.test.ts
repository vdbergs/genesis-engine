import { describe, expect, it } from 'vitest';
import { isNoTestFiles, splitSelfCheck } from './selfCheck.js';

describe('splitSelfCheck', () => {
  it('runs a client test path in client/ with the relative path', () => {
    expect(splitSelfCheck(['vitest', 'run', 'client/src/world/visual-docs.test.ts'])).toEqual([
      { cwd: 'client', args: ['vitest', 'run', 'src/world/visual-docs.test.ts'] },
    ]);
  });

  it('runs a root test path at the root, unchanged', () => {
    expect(splitSelfCheck(['vitest', 'run', 'src/a.test.ts'])).toEqual([{ cwd: '.', args: ['vitest', 'run', 'src/a.test.ts'] }]);
  });

  it('runs a mixed command twice, once per folder', () => {
    expect(splitSelfCheck(['vitest', 'run', 'src/a.test.ts', 'client/src/b.test.ts'])).toEqual([
      { cwd: '.', args: ['vitest', 'run', 'src/a.test.ts'] },
      { cwd: 'client', args: ['vitest', 'run', 'src/b.test.ts'] },
    ]);
  });
});

describe('isNoTestFiles', () => {
  it('detects the runner finding no test files', () => {
    expect(isNoTestFiles('No test files found, exiting with code 1')).toBe(true);
  });

  it('does not treat an ordinary failure as a plan problem', () => {
    expect(isNoTestFiles('AssertionError: expected 1 to be 2')).toBe(false);
  });
});
