import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import { spawnGitRunner } from '../git/worktrees.js';
import { addReferenceWithPR } from './index.js';
import { git, makeTestRepo, PNG, type TestRepo } from './test-repo.js';

describe('addReferenceWithPR (real git): races and retries', () => {
  let fixture: TestRepo;
  let origin: string;
  let repo: string;
  beforeEach(() => {
    fixture = makeTestRepo();
    ({ origin, repo } = fixture);
  });
  afterEach(() => fixture.cleanup());

  it('yields and picks the next number when another process pushed the same number at the same time', async () => {
    const github = new FakeGitHub();
    let raced = false;
    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      {
        repoRoot: repo,
        github,
        gitRunner: async (args, opts) => {
          const r = await spawnGitRunner(args, opts);
          if (args[0] === 'push' && args.includes('-u') && !raced) {
            raced = true;
            git(repo, 'push', 'origin', 'main:genesis/reference-02-aaa');
          }
          return r;
        },
      },
    );
    expect(result.number).toBe(3);
    const heads = git(origin, 'branch', '--list', 'genesis/*');
    expect(heads).toContain('genesis/reference-02-aaa');
    expect(heads).toContain('genesis/reference-03-dusk');
    expect(heads).not.toContain('genesis/reference-02-dusk');
  });

  it('retries the follow-up issue and names the open PR when it keeps failing', async () => {
    let calls = 0;
    const flaky = new FakeGitHub();
    const createIssue = flaky.createIssue.bind(flaky);
    flaky.createIssue = async (opts) => {
      calls += 1;
      if (calls < 2) throw new Error('rate limited');
      return createIssue(opts);
    };
    const ok = await addReferenceWithPR(
      { filename: 'a.png', data: PNG },
      { repoRoot: repo, github: flaky, gitRunner: spawnGitRunner },
    );
    expect(calls).toBe(2);
    expect(ok.issueNumber).toBeGreaterThan(0);

    const broken = new FakeGitHub();
    broken.createIssue = async () => {
      throw new Error('rate limited');
    };
    await expect(
      addReferenceWithPR(
        { filename: 'b.png', data: PNG },
        { repoRoot: repo, github: broken, gitRunner: spawnGitRunner },
      ),
    ).rejects.toThrow(/opened as PR #\d+.*rate limited.*Do not add the reference again/);
  });
});
