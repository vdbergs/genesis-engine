import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import { spawnGitRunner } from '../git/worktrees.js';
import { addReferenceWithPR } from './index.js';
import { git, makeTestRepo, PNG, type TestRepo } from './test-repo.js';

describe('addReferenceWithPR (real git)', () => {
  let fixture: TestRepo;
  let origin: string;
  let repo: string;
  beforeEach(() => {
    fixture = makeTestRepo();
    ({ origin, repo } = fixture);
  });
  afterEach(() => fixture.cleanup());

  it('pushes a branch with the image and brief, opens a PR and the CEO issue, and leaves the checkout alone', async () => {
    git(repo, 'checkout', '-b', 'my-work');
    writeFileSync(join(repo, 'wip.txt'), 'work in progress');
    const github = new FakeGitHub();

    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      { note: 'warm windows', repoRoot: repo, github, gitRunner: spawnGitRunner },
    );

    expect(result.number).toBe(2);
    expect(result.branch).toBe('genesis/reference-02-dusk');
    const files = git(origin, 'ls-tree', '-r', '--name-only', result.branch).split('\n');
    expect(files).toContain('docs/visual/references/02-dusk.png');
    expect(files).toContain('docs/visual/references/02-dusk.md');
    expect(git(origin, 'show', `${result.branch}:docs/visual/references/02-dusk.md`)).toContain(
      'warm windows',
    );

    const issues = await github.listOpenIssues(['genesis']);
    expect(issues).toHaveLength(1);
    expect(issues[0].number).toBe(result.issueNumber);
    expect(issues[0].body).toContain(`#${result.prNumber}`);

    // The caller's checkout is untouched: same branch, work in progress intact, no leftovers.
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('my-work');
    expect(readFileSync(join(repo, 'wip.txt'), 'utf8')).toBe('work in progress');
    expect(existsSync(join(repo, 'docs', 'visual', 'references', '02-dusk.png'))).toBe(false);
    expect(git(repo, 'branch', '--list', result.branch).trim()).toBe('');
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });

  it('skips numbers claimed by unmerged reference branches on the remote', async () => {
    git(repo, 'push', 'origin', 'main:genesis/reference-02-pending');
    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      { repoRoot: repo, github: new FakeGitHub(), gitRunner: spawnGitRunner },
    );
    expect(result.number).toBe(3);
    expect(result.branch).toBe('genesis/reference-03-dusk');
  });

  it('gives concurrent adds in one process different numbers', async () => {
    const github = new FakeGitHub();
    const add = (filename: string) =>
      addReferenceWithPR(
        { filename, data: PNG },
        { repoRoot: repo, github, gitRunner: spawnGitRunner },
      );
    const results = await Promise.all([add('a.png'), add('b.png')]);
    expect(results.map((r) => r.number).sort()).toEqual([2, 3]);
  });
});
