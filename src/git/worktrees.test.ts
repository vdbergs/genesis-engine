/**
 * Tests for the git worktree manager.
 *
 * Integration tests run real git against a temporary local bare repo (no
 * network, no real repo touched). Refusal and guard tests assert the safe
 * cleanup rules: dirty worktrees and unpushed commits block `remove`, and
 * paths outside the worktrees folder are never touched.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assertPathInsideDir,
  branchForIssue,
  createGitResult,
  FakeGitRunner,
  isPathInsideDir,
  parseIssueNumber,
  parseWorktreeList,
  WorktreeError,
  WorktreeManager,
} from './worktrees.js';

function git(args: string[], cwd: string): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`);
  }
  return result.stdout;
}

interface Fixture {
  tmpRoot: string;
  seedDir: string;
  bareDir: string;
  worktreesDir: string;
  manager: WorktreeManager;
}

const fixtures: Fixture[] = [];

function makeFixture(): Fixture {
  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'genesis-worktrees-'));
  const bareDir = path.join(tmpRoot, 'remote.git');
  const seedDir = path.join(tmpRoot, 'seed');
  // A space in the folder name proves argument arrays survive Windows paths
  // with spaces (no shell quoting anywhere in the runner).
  const worktreesDir = path.join(tmpRoot, 'work trees');

  git(['init', '--bare', bareDir], tmpRoot);
  git(['init', '-b', 'main', seedDir], tmpRoot);
  git(['config', 'user.email', 'grace@example.com'], seedDir);
  git(['config', 'user.name', 'Grace Hopper'], seedDir);
  writeFileSync(path.join(seedDir, 'README.md'), '# seed\n');
  git(['add', '-A'], seedDir);
  git(['commit', '-m', 'initial'], seedDir);
  git(['remote', 'add', 'origin', bareDir], seedDir);
  git(['push', '-u', 'origin', 'main'], seedDir);

  const manager = new WorktreeManager({ repoRoot: seedDir, worktreesDir });
  const fixture = { tmpRoot, seedDir, bareDir, worktreesDir, manager };
  fixtures.push(fixture);
  return fixture;
}

afterAll(() => {
  // Fixtures live under the OS tmp dir; the OS reclaims them. Removing
  // worktrees here would fight parallel teammates' checkouts, so leave them.
  fixtures.length = 0;
});

async function expectWorktreeError(
  promise: Promise<unknown>,
  code: WorktreeError['code'],
): Promise<WorktreeError> {
  const error = await promise.catch((error: unknown) => error);
  expect(error).toBeInstanceOf(WorktreeError);
  expect((error as WorktreeError).code).toBe(code);
  return error as WorktreeError;
}

// Real git spawns are slow on Windows under a parallel suite; 5s is too tight. Each test has its
// own fixture, so they run concurrently.
const GIT_TIMEOUT = { timeout: 60_000 };

describe('worktree lifecycle (integration, local bare remote)', GIT_TIMEOUT, () => {
  it('local-first: starts from local main even when it is ahead of the remote, and pushes nothing', { timeout: 120_000 }, async () => {
    const fx = makeFixture();
    writeFileSync(path.join(fx.seedDir, 'local-only.txt'), 'merged locally, not flown yet\n');
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'local merge'], fx.seedDir);
    const local = new WorktreeManager({ repoRoot: fx.seedDir, worktreesDir: fx.worktreesDir, local: true });

    const created = await local.create(31);
    expect(existsSync(path.join(created.path, 'local-only.txt'))).toBe(true);
    writeFileSync(path.join(created.path, 'work.txt'), 'w\n');
    await local.commitAll(31, 'work');
    expect(await local.diff(31)).toContain('work.txt');
    expect(await local.diff(31)).not.toContain('local-only.txt');
    expect(await local.push(31)).toEqual({ branch: 'genesis/issue-31', remote: 'local' });
    expect(git(['branch', '--list', 'genesis/issue-31'], fx.bareDir).trim()).toBe('');
    await local.remove(31);
  });

  it('creates a branch genesis/issue-<n> from the default branch', async () => {
    const { manager, seedDir } = makeFixture();
    const created = await manager.create(7);

    expect(created.branch).toBe('genesis/issue-7');
    expect(created.path).toBe(path.join(manager.worktreePath(7)));
    expect(git(['rev-parse', '--verify', 'refs/heads/genesis/issue-7'], seedDir).trim()).not.toBe(
      '',
    );
    // Worktree content matches the default branch tip.
    expect(
      git(['rev-parse', 'HEAD'], created.path).trim() ===
        git(['rev-parse', 'main'], seedDir).trim(),
    ).toBe(true);
  });

  it('lists worktrees with parsed issue numbers', async () => {
    const { manager } = makeFixture();
    await manager.create(3);
    const infos = await manager.list();

    const entry = infos.find((info) => info.issueNumber === 3);
    expect(entry).toBeDefined();
    expect(entry?.branch).toBe('genesis/issue-3');
    // The main checkout is listed too, without an issue number.
    expect(infos.some((info) => info.issueNumber === null)).toBe(true);
  });

  /** Push one more commit to the issue branch from another clone, as a later run would. */
  function pushFromElsewhere(fx: Fixture, issue: number, file: string): void {
    const other = path.join(fx.tmpRoot, `other-${issue}-${file}`);
    git(['clone', '-b', `genesis/issue-${issue}`, fx.bareDir, other], fx.tmpRoot);
    git(['config', 'user.email', 'ada@example.com'], other);
    git(['config', 'user.name', 'Ada Lovelace'], other);
    writeFileSync(path.join(other, file), `${file}\n`);
    git(['add', '-A'], other);
    git(['commit', '-m', `add ${file}`], other);
    git(['push', 'origin', `genesis/issue-${issue}`], other);
  }

  // Two clones and about twenty git steps: slower than the rest.
  it('catches a stale local branch up with the pushed one before working on it', { timeout: 120_000 }, async () => {
    const fx = makeFixture();
    const first = await fx.manager.create(5);
    writeFileSync(path.join(first.path, 'a.txt'), 'a\n');
    await fx.manager.commitAll(5, 'a');
    await fx.manager.push(5);
    await fx.manager.remove(5, { force: true });
    pushFromElsewhere(fx, 5, 'b.txt');

    const again = await fx.manager.create(5);
    expect(existsSync(path.join(again.path, 'b.txt'))).toBe(true);
    writeFileSync(path.join(again.path, 'c.txt'), 'c\n');
    await fx.manager.commitAll(5, 'c');
    await expect(fx.manager.push(5)).resolves.toMatchObject({ branch: 'genesis/issue-5' });
  });

  // Two clones and about twenty git steps: slower than the rest.
  it('merges commits pushed meanwhile and pushes again instead of failing', { timeout: 120_000 }, async () => {
    const fx = makeFixture();
    const created = await fx.manager.create(6);
    writeFileSync(path.join(created.path, 'a.txt'), 'a\n');
    await fx.manager.commitAll(6, 'a');
    await fx.manager.push(6);
    pushFromElsewhere(fx, 6, 'b.txt');
    writeFileSync(path.join(created.path, 'c.txt'), 'c\n');
    await fx.manager.commitAll(6, 'c');

    await fx.manager.push(6);

    const files = git(['ls-tree', '--name-only', 'genesis/issue-6'], fx.bareDir);
    expect(files).toContain('b.txt');
    expect(files).toContain('c.txt');
  });

  it('commits and pushes to the local bare remote, then removes cleanly', async () => {
    const { manager, bareDir } = makeFixture();
    const created = await manager.create(1);
    writeFileSync(path.join(created.path, 'feature.txt'), 'hello\n');

    const commit = await manager.commitAll(1, 'issue 1: add feature');
    expect(commit.committed).toBe(true);
    expect(commit.commit).toMatch(/^[0-9a-f]{40}$/);

    await manager.push(1);
    expect(git(['show-ref', 'refs/heads/genesis/issue-1'], bareDir).trim()).toContain(
      'genesis/issue-1',
    );

    const removed = await manager.remove(1);
    expect(removed.removed).toBe(true);
    expect((await manager.list()).some((info) => info.issueNumber === 1)).toBe(false);
  });

  it('diffs committed branch changes against the default branch', async () => {
    const { manager } = makeFixture();
    const created = await manager.create(5);
    expect(await manager.diff(5)).toBe('');

    writeFileSync(path.join(created.path, 'fix.txt'), 'fixed\n');
    await manager.commitAll(5, 'issue 5: fix');
    const diff = await manager.diff(5);
    expect(diff).toContain('fix.txt');
    expect(diff).toContain('+fixed');
  });

  it("commitAll is a no-op on a clean tree, and leaves the artist's .genesis-design folder out", async () => {
    const { manager } = makeFixture();
    const created = await manager.create(11);
    await expect(manager.commitAll(11, 'nothing to do')).resolves.toEqual({
      committed: false,
      commit: null,
    });
    mkdirSync(path.join(created.path, '.genesis-design', 'out'), { recursive: true });
    writeFileSync(path.join(created.path, '.genesis-design', 'out', 'a.svg'), '<svg/>');
    await expect(manager.commitAll(11, 'only design')).resolves.toEqual({ committed: false, commit: null });
  });

  it('refuses invalid issue numbers and duplicate creation', async () => {
    const { manager } = makeFixture();
    await expectWorktreeError(manager.create(0), 'InvalidIssueNumber');
    await expectWorktreeError(manager.create(-2), 'InvalidIssueNumber');
    await expectWorktreeError(manager.create(1.5), 'InvalidIssueNumber');

    await manager.create(4);
    await expectWorktreeError(manager.create(4), 'AlreadyExists');
  });

  it('resumes a worktree an earlier process left, keeping uncommitted work, when asked', async () => {
    const { manager } = makeFixture();
    const first = await manager.create(22);
    writeFileSync(path.join(first.path, 'unfinished.txt'), 'work in progress');

    const resumed = await manager.create(22, { resume: true });

    expect(resumed).toEqual(first);
    expect(readFileSync(path.join(resumed.path, 'unfinished.txt'), 'utf8')).toBe('work in progress');
  });

  it('clears a leftover folder git no longer tracks, then creates the worktree', async () => {
    const { manager } = makeFixture();
    const leftover = manager.worktreePath(21);
    mkdirSync(path.join(leftover, 'node_modules', 'leftover'), { recursive: true });

    const created = await manager.create(21);

    expect(created.path).toBe(leftover);
    expect((await manager.list()).some((w) => path.resolve(w.path) === path.resolve(leftover))).toBe(true);
  });

  it('refuses empty commit messages and unknown worktrees', async () => {
    const { manager } = makeFixture();
    await manager.create(12);
    await expectWorktreeError(manager.commitAll(12, '   '), 'EmptyMessage');
    await expectWorktreeError(manager.commitAll(99, 'nope'), 'NotFound');
    await expectWorktreeError(manager.push(99), 'NotFound');
    await expectWorktreeError(manager.remove(99), 'NotFound');
  });
});

describe('safe cleanup refusals', GIT_TIMEOUT, () => {
  it('refuses to remove a dirty worktree, then allows it after commit+push', async () => {
    const { manager } = makeFixture();
    const created = await manager.create(2);
    writeFileSync(path.join(created.path, 'dirty.txt'), 'uncommitted\n');

    await expectWorktreeError(manager.remove(2), 'DirtyWorktree');
    // Still registered: nothing was deleted.
    expect((await manager.list()).some((info) => info.issueNumber === 2)).toBe(true);

    await manager.commitAll(2, 'issue 2: dirty work');
    await expectWorktreeError(manager.remove(2), 'UnpushedChanges');

    await manager.push(2);
    await expect(manager.remove(2)).resolves.toMatchObject({ removed: true });
  });

  it('force removes a dirty worktree but keeps the branch', async () => {
    const { manager, seedDir } = makeFixture();
    const created = await manager.create(5);
    writeFileSync(path.join(created.path, 'dirty.txt'), 'uncommitted\n');

    await expect(manager.remove(5, { force: true })).resolves.toMatchObject({ removed: true });
    // Committed history survives cleanup: the branch ref stays in the repo.
    expect(git(['rev-parse', '--verify', 'refs/heads/genesis/issue-5'], seedDir).trim()).not.toBe(
      '',
    );
  });

  it('refuses paths outside the worktrees folder', () => {
    const { worktreesDir, tmpRoot } = makeFixture();

    // Strictly inside: allowed (no throw).
    expect(isPathInsideDir(worktreesDir, path.join(worktreesDir, 'issue-9'))).toBe(true);
    expect(() =>
      assertPathInsideDir(worktreesDir, path.join(worktreesDir, 'issue-9')),
    ).not.toThrow();

    // The folder itself is not "inside" itself.
    expect(isPathInsideDir(worktreesDir, worktreesDir)).toBe(false);
    // Sibling directory.
    expect(isPathInsideDir(worktreesDir, path.join(tmpRoot, 'elsewhere'))).toBe(false);
    // Traversal with .. segments.
    expect(isPathInsideDir(worktreesDir, path.join(worktreesDir, '..', 'evil'))).toBe(false);
    // Absolute path on another root.
    const otherRoot = path.join(path.parse(tmpRoot).root, 'genesis-outside-probe');
    expect(isPathInsideDir(worktreesDir, otherRoot)).toBe(false);

    expect(() => assertPathInsideDir(worktreesDir, worktreesDir)).toThrowError(WorktreeError);
    expect(() => assertPathInsideDir(worktreesDir, path.join(tmpRoot, 'elsewhere'))).toThrowError(
      /not inside the worktrees folder/,
    );
    try {
      assertPathInsideDir(worktreesDir, path.join(worktreesDir, '..', 'evil'));
      expect.unreachable();
    } catch (error) {
      expect((error as WorktreeError).code).toBe('UnsafePath');
    }
  });
});

describe('injectable git runner (offline, no shell strings)', () => {
  it('drives git through argument arrays only', async () => {
    const fake = new FakeGitRunner([
      createGitResult(), // fetch (best-effort)
      createGitResult(), // rev-parse remote ref: origin/main exists
      createGitResult(), // fetch of the issue branch (best-effort)
      createGitResult({ exitCode: 1, stderr: 'unknown revision' }), // local branch ref missing
      createGitResult({ exitCode: 1, stderr: 'unknown revision' }), // remote branch ref missing
      createGitResult(), // worktree add
    ]);
    const manager = new WorktreeManager({
      repoRoot: path.join(tmpdir(), 'genesis-fake-repo'),
      worktreesDir: mkdtempSync(path.join(tmpdir(), 'genesis-fake-wt-')),
      runner: fake.runner,
    });

    const created = await manager.create(5);
    expect(created.branch).toBe('genesis/issue-5');
    expect(fake.pending).toBe(0);
    // Every invocation is an argument array: no shell strings, so Windows
    // paths with spaces or backslashes pass through verbatim.
    for (const call of fake.calls) {
      expect(Array.isArray(call.args)).toBe(true);
      for (const arg of call.args) {
        expect(typeof arg).toBe('string');
      }
    }
    const add = fake.calls.find((call) => call.args[0] === 'worktree' && call.args[1] === 'add');
    expect(add?.args).toEqual([
      'worktree',
      'add',
      created.path,
      '-b',
      'genesis/issue-5',
      'origin/main',
    ]);
  });

  it('starts a new branch from startFrom (a visual set branch) in local mode', async () => {
    const fake = new FakeGitRunner([
      createGitResult(), // rev-parse default branch
      createGitResult({ exitCode: 1 }), // local branch ref missing
      createGitResult(), // worktree add
    ]);
    const manager = new WorktreeManager({
      repoRoot: path.join(tmpdir(), 'genesis-fake-repo'),
      worktreesDir: mkdtempSync(path.join(tmpdir(), 'genesis-fake-wt-')),
      runner: fake.runner,
      local: true,
    });

    const created = await manager.create(7, { startFrom: 'genesis/set-3' });

    const add = fake.calls.find((call) => call.args[0] === 'worktree' && call.args[1] === 'add');
    expect(add?.args).toEqual(['worktree', 'add', created.path, '-b', 'genesis/issue-7', 'genesis/set-3']);
  });

  it('enforces the dirty-worktree refusal without touching git removal', async () => {
    const worktreesDir = mkdtempSync(path.join(tmpdir(), 'genesis-fake-wt-'));
    const target = path.join(worktreesDir, 'issue-6');
    mkdirSync(target, { recursive: true });
    const porcelain =
      `worktree ${target}\nHEAD abcdef1\nbranch refs/heads/genesis/issue-6\n\n` +
      `worktree /repo\nHEAD abcdef0\nbranch refs/heads/main\n\n`;
    const fake = new FakeGitRunner([
      createGitResult({ stdout: porcelain }), // requireRegistered -> list()
      createGitResult({ stdout: ' M dirty.txt\n' }), // status: dirty
    ]);
    const manager = new WorktreeManager({
      repoRoot: '/repo',
      worktreesDir,
      runner: fake.runner,
    });

    await expectWorktreeError(manager.remove(6), 'DirtyWorktree');
    expect(fake.calls.some((call) => call.args[1] === 'remove')).toBe(false);
  });
});

describe('helpers', () => {
  it('names branches and parses issue numbers', () => {
    expect(branchForIssue(6)).toBe('genesis/issue-6');
    expect(parseIssueNumber('genesis/issue-6')).toBe(6);
    expect(parseIssueNumber('issue-42')).toBe(42);
    expect(parseIssueNumber('main')).toBe(null);
    expect(parseIssueNumber('genesis/issue-0')).toBe(null);
    expect(parseIssueNumber('genesis/issue-abc')).toBe(null);
  });

  it('parses porcelain worktree lists', () => {
    const infos = parseWorktreeList(
      'worktree /repo\nHEAD 1111111\nbranch refs/heads/main\n\n' +
        'worktree /repo/.genesis/worktrees/issue-6\nHEAD 2222222\nbranch refs/heads/genesis/issue-6\n\n' +
        'worktree /repo\nHEAD 1111111\nbranch refs/heads/main\nbare\n\n',
    );
    expect(infos).toHaveLength(3);
    expect(infos[1]).toMatchObject({ branch: 'genesis/issue-6', issueNumber: 6, bare: false });
    expect(infos[0]?.issueNumber).toBe(null);
    expect(infos[2]?.bare).toBe(true);
  });
});

describe('mergeBase: merging local main into an approved branch (integration)', GIT_TIMEOUT, () => {
  /** A local-mode manager whose issue branch and local main both changed since the branch left main. */
  async function diverged(
    issue: number,
    files: { branch: Record<string, string>; main: Record<string, string> },
    scriptRunner?: (dir: string, script: string) => { ok: boolean; output: string },
  ): Promise<{ fx: Fixture; manager: WorktreeManager; wt: string }> {
    const fx = makeFixture();
    mkdirSync(path.join(fx.seedDir, 'docs'), { recursive: true });
    writeFileSync(path.join(fx.seedDir, 'docs', 'legacy-inventory.md'), 'inventory v1\n');
    writeFileSync(path.join(fx.seedDir, 'code.txt'), 'line 1\n');
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'base'], fx.seedDir);
    const manager = new WorktreeManager({ repoRoot: fx.seedDir, worktreesDir: fx.worktreesDir, local: true, scriptRunner });
    const wt = (await manager.create(issue)).path;
    for (const [file, text] of Object.entries(files.branch)) writeFileSync(path.join(wt, file), text);
    await manager.commitAll(issue, 'branch work');
    for (const [file, text] of Object.entries(files.main)) writeFileSync(path.join(fx.seedDir, file), text);
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'main moved on'], fx.seedDir);
    return { fx, manager, wt };
  }

  it('merges a local main that moved on cleanly and commits the merge', { timeout: 60_000 }, async () => {
    const { manager, wt } = await diverged(41, { branch: { 'work.txt': 'w\n' }, main: { 'other.txt': 'o\n' } });

    const result = await manager.mergeBase(41);

    expect(result).toMatchObject({ status: 'clean', conflicted: [], regenerated: [] });
    expect(existsSync(path.join(wt, 'other.txt'))).toBe(true);
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
    expect(git(['rev-list', '--parents', '-n', '1', 'HEAD'], wt).trim().split(' ')).toHaveLength(3);
  });

  it('commits leftover changes to a tracked file, then merges cleanly and keeps them', { timeout: 60_000 }, async () => {
    const { manager, wt } = await diverged(45, { branch: { 'work.txt': 'w\n' }, main: { 'other.txt': 'o\n' } });
    writeFileSync(path.join(wt, 'code.txt'), 'line 1 edited\n');
    // Ignored through the repo's exclude file, so main need not carry the rule.
    const exclude = path.resolve(wt, git(['rev-parse', '--git-path', 'info/exclude'], wt).trim());
    mkdirSync(path.dirname(exclude), { recursive: true });
    writeFileSync(exclude, 'build/\n');
    mkdirSync(path.join(wt, 'build'));
    writeFileSync(path.join(wt, 'build', 'out.js'), 'x\n');

    const result = await manager.mergeBase(45);

    expect(result).toMatchObject({ status: 'clean', conflicted: [], regenerated: [] });
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
    expect(git(['show', 'HEAD^1:code.txt'], wt)).toMatch(/^line 1 edited\r?\n$/);
    expect(git(['log', '-1', '--format=%s', 'HEAD^1'], wt).trim()).toBe('Genesis: work on #45 (kept before merging main)');
    expect(existsSync(path.join(wt, 'other.txt'))).toBe(true);
    expect(existsSync(path.join(wt, 'build', 'out.js'))).toBe(true);
    expect(git(['ls-files', 'build'], wt).trim()).toBe('');
  });

  it('reports a failed commit of leftover changes as the detail and does not merge', { timeout: 60_000 }, async () => {
    const { fx, manager, wt } = await diverged(46, { branch: { 'work.txt': 'w\n' }, main: { 'other.txt': 'o\n' } });
    // Hooks of a linked worktree live in the seed repo, which belongs to this test only.
    writeFileSync(path.join(fx.seedDir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho hook says no >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(path.join(wt, 'code.txt'), 'line 1 edited\n');
    const before = git(['rev-parse', 'HEAD'], wt).trim();

    const result = await manager.mergeBase(46);

    expect(result.status).toBe('conflict');
    expect(result.conflicted).toEqual([]);
    expect(result.detail).toContain('could not commit');
    expect(result.detail).toContain('no merge was attempted');
    expect(git(['rev-parse', 'HEAD'], wt).trim()).toBe(before);
    expect(existsSync(path.join(wt, 'other.txt'))).toBe(false);
  });

  it('resolves a conflict only in docs/legacy-inventory.md by regenerating it',{ timeout: 60_000 }, async () => {
    const calls: Array<[string, string]> = [];
    const { manager, wt } = await diverged(
      42,
      { branch: { 'docs/legacy-inventory.md': 'inventory branch\n', 'work.txt': 'w\n' }, main: { 'docs/legacy-inventory.md': 'inventory main\n' } },
      (dir, script) => {
        calls.push([dir, script]);
        writeFileSync(path.join(dir, 'docs', 'legacy-inventory.md'), 'inventory regenerated\n');
        return { ok: true, output: '' };
      },
    );

    const result = await manager.mergeBase(42);

    expect(result).toMatchObject({ status: 'clean', conflicted: [], regenerated: ['docs/legacy-inventory.md'] });
    expect(calls).toEqual([[wt, 'inventory:legacy']]);
    expect(readFileSync(path.join(wt, 'docs', 'legacy-inventory.md'), 'utf8')).toBe('inventory regenerated\n');
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
    expect(git(['show', 'HEAD:docs/legacy-inventory.md'], wt)).toBe('inventory regenerated\n');
  });

  it('aborts a real conflict, leaving the branch as it was, and names the files', { timeout: 60_000 }, async () => {
    const calls: string[] = [];
    const { manager, wt } = await diverged(
      43,
      { branch: { 'code.txt': 'branch line\n', 'docs/legacy-inventory.md': 'inventory branch\n' }, main: { 'code.txt': 'main line\n', 'docs/legacy-inventory.md': 'inventory main\n' } },
      (_dir, script) => {
        calls.push(script);
        return { ok: true, output: '' };
      },
    );
    const before = git(['rev-parse', 'HEAD'], wt).trim();

    const result = await manager.mergeBase(43);

    expect(result.status).toBe('conflict');
    expect(result.conflicted.sort()).toEqual(['code.txt', 'docs/legacy-inventory.md']);
    expect(result.detail).toContain('code.txt');
    expect(calls).toEqual([]);
    expect(git(['rev-parse', 'HEAD'], wt).trim()).toBe(before);
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
    expect(readFileSync(path.join(wt, 'code.txt'), 'utf8')).toMatch(/^branch line\r?\n$/); // autocrlf may check it out with CRLF
  });

  it('aborts when regenerating the inventory fails', { timeout: 60_000 }, async () => {
    const { manager, wt } = await diverged(
      44,
      { branch: { 'docs/legacy-inventory.md': 'inventory branch\n' }, main: { 'docs/legacy-inventory.md': 'inventory main\n' } },
      () => ({ ok: false, output: 'boom' }),
    );
    const before = git(['rev-parse', 'HEAD'], wt).trim();

    const result = await manager.mergeBase(44);

    expect(result).toMatchObject({ status: 'conflict', conflicted: ['docs/legacy-inventory.md'] });
    expect(result.detail).toContain('boom');
    expect(git(['rev-parse', 'HEAD'], wt).trim()).toBe(before);
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
  });
});

describe('rebaseOnBase: rebasing a ticket branch onto local main (integration)', GIT_TIMEOUT, () => {
  async function diverged(
    issue: number,
    files: { branch: Record<string, string>; main: Record<string, string> },
  ): Promise<{ manager: WorktreeManager; wt: string; fx: Fixture }> {
    const fx = makeFixture();
    writeFileSync(path.join(fx.seedDir, 'code.txt'), 'line 1\n');
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'base'], fx.seedDir);
    const manager = new WorktreeManager({ repoRoot: fx.seedDir, worktreesDir: fx.worktreesDir, local: true });
    const wt = (await manager.create(issue)).path;
    for (const [file, text] of Object.entries(files.branch)) writeFileSync(path.join(wt, file), text);
    await manager.commitAll(issue, 'branch work');
    for (const [file, text] of Object.entries(files.main)) writeFileSync(path.join(fx.seedDir, file), text);
    if (Object.keys(files.main).length > 0) {
      git(['add', '-A'], fx.seedDir);
      git(['commit', '-m', 'main moved on'], fx.seedDir);
    }
    return { manager, wt, fx };
  }

  it('rebases onto a main that moved on without conflicts, so the check sees the new main', { timeout: 60_000 }, async () => {
    const { manager, wt, fx } = await diverged(61, { branch: { 'work.txt': 'w\n' }, main: { 'other.txt': 'o\n' } });
    const mainTip = git(['rev-parse', 'main'], fx.seedDir).trim();

    const result = await manager.rebaseOnBase(61);

    expect(result.status).toBe('rebased');
    expect(result.mainCommit).toBe(mainTip);
    expect(result.baseBefore).not.toBe(mainTip);
    expect(result.branchAfter).toBe(git(['rev-parse', 'HEAD'], wt).trim());
    git(['merge-base', '--is-ancestor', 'main', 'HEAD'], wt);
    expect(existsSync(path.join(wt, 'other.txt'))).toBe(true);
    expect(existsSync(path.join(wt, 'work.txt'))).toBe(true);
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
  });

  it('is unchanged when main has not moved', { timeout: 60_000 }, async () => {
    const { manager, wt } = await diverged(62, { branch: { 'work.txt': 'w\n' }, main: {} });
    const before = git(['rev-parse', 'HEAD'], wt).trim();

    const result = await manager.rebaseOnBase(62);

    expect(result.status).toBe('unchanged');
    expect(git(['rev-parse', 'HEAD'], wt).trim()).toBe(before);
  });

  it('aborts on a conflict, leaves the branch at its commit and reports the files', { timeout: 60_000 }, async () => {
    const { manager, wt } = await diverged(63, { branch: { 'code.txt': 'branch\n' }, main: { 'code.txt': 'main\n' } });
    const before = git(['rev-parse', 'HEAD'], wt).trim();

    const result = await manager.rebaseOnBase(63);

    expect(result.status).toBe('drift');
    expect(result.conflicted).toEqual(['code.txt']);
    expect(git(['rev-parse', 'HEAD'], wt).trim()).toBe(before);
    expect(git(['status', '--porcelain'], wt).trim()).toBe('');
    const gitDir = path.resolve(wt, git(['rev-parse', '--git-dir'], wt).trim());
    expect(existsSync(path.join(gitDir, 'rebase-merge'))).toBe(false);
    expect(existsSync(path.join(gitDir, 'rebase-apply'))).toBe(false);
  });
});

describe('resetBranchToBase: a fresh branch from local main (integration)', GIT_TIMEOUT, () => {
  it('points the ticket branch at the current local main HEAD, dropping its work', { timeout: 60_000 }, async () => {
    const fx = makeFixture();
    writeFileSync(path.join(fx.seedDir, 'code.txt'), 'line 1' + String.fromCharCode(10));
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'base'], fx.seedDir);
    const manager = new WorktreeManager({ repoRoot: fx.seedDir, worktreesDir: fx.worktreesDir, local: true });
    const wt = (await manager.create(71)).path;
    writeFileSync(path.join(wt, 'work.txt'), 'w');
    await manager.commitAll(71, 'branch work');
    writeFileSync(path.join(fx.seedDir, 'other.txt'), 'o');
    git(['add', '-A'], fx.seedDir);
    git(['commit', '-m', 'main moved on'], fx.seedDir);
    await manager.remove(71, { force: true });

    await manager.resetBranchToBase(71);

    const mainTip = git(['rev-parse', 'main'], fx.seedDir).trim();
    expect(git(['rev-parse', branchForIssue(71)], fx.seedDir).trim()).toBe(mainTip);
  });
});
