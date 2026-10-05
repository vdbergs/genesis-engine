import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import { spawnGitRunner } from '../git/worktrees.js';
import { addReferenceWithPR, readImageFile } from './index.js';
import { git, makeTestRepo, PNG, type TestRepo } from './test-repo.js';

describe('addReferenceWithPR (real git): failures', () => {
  let fixture: TestRepo;
  let dir: string;
  let repo: string;
  beforeEach(() => {
    fixture = makeTestRepo();
    ({ dir, repo } = fixture);
  });
  afterEach(() => fixture.cleanup());

  it('fails without opening a PR when the push fails', async () => {
    git(repo, 'remote', 'set-url', '--push', 'origin', join(dir, 'missing.git'));
    const github = new FakeGitHub();

    await expect(
      addReferenceWithPR(
        { filename: 'a.png', data: PNG },
        { repoRoot: repo, github, gitRunner: spawnGitRunner },
      ),
    ).rejects.toThrow(/git push failed/);

    expect(await github.listOpenIssues()).toEqual([]);
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(git(repo, 'branch', '--list', 'genesis/*').trim()).toBe('');
  });

  it('fails when the base branch cannot be fetched', async () => {
    await expect(
      addReferenceWithPR(
        { filename: 'a.png', data: PNG },
        {
          repoRoot: repo,
          github: new FakeGitHub(),
          gitRunner: spawnGitRunner,
          baseBranch: 'nope',
        },
      ),
    ).rejects.toThrow(/git fetch failed/);
  });

  it('rejects a bad image before any git work', async () => {
    const calls: unknown[] = [];
    await expect(
      addReferenceWithPR(
        { filename: 'a.png', data: Buffer.from('nope') },
        {
          repoRoot: repo,
          github: new FakeGitHub(),
          gitRunner: async (args) => {
            calls.push(args);
            return { stdout: '', stderr: '', exitCode: 0 };
          },
        },
      ),
    ).rejects.toThrow(/not a valid PNG/);
    expect(calls).toEqual([]);
  });

  it('reads an image from disk with a size check', () => {
    writeFileSync(join(dir, 'a.png'), PNG);
    expect(readImageFile(join(dir, 'a.png')).filename).toBe('a.png');
    expect(() => readImageFile(join(dir, 'missing.png'))).toThrow(/not found/);
  });
});
