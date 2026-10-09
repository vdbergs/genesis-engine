/**
 * Git worktree manager: one worktree per issue, with safe cleanup.
 *
 * Each issue is built in its own worktree on a branch `genesis/issue-<n>`
 * based on the default branch. Cleanup at the end of an issue must never
 * destroy unpushed work: `remove()` refuses a worktree with uncommitted or
 * unpushed changes unless `force` is passed, and it only ever deletes paths
 * inside the configured worktrees folder.
 *
 * All git access goes through an injectable {@link GitRunner} that receives
 * argument arrays (never shell strings), so paths with spaces and Windows
 * backslashes are passed verbatim and everything is testable offline: unit
 * tests inject {@link FakeGitRunner}, integration tests run real git against
 * a temporary local bare repo.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { npmRunAsync } from '../tools/index.js';

/** Result of one git invocation. */
export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Runs one git command. `args` is an argument array passed to the git
 * binary directly (no shell), so no quoting or escaping is ever needed.
 */
export type GitRunner = (args: readonly string[], options: { cwd: string }) => Promise<GitResult>;

/**
 * Default runner: spawns the real `git` binary with `shell: false`, so
 * argument arrays reach the process verbatim on every platform (including
 * Windows paths with spaces or backslashes).
 */
export async function spawnGitRunner(
  args: readonly string[],
  options: { cwd: string },
): Promise<GitResult> {
  return new Promise<GitResult>((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error: Error) => {
      reject(error);
    });
    child.on('close', (code: number | null) => {
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
  });
}

/** Scripted in-memory git runner for offline unit tests. */
export class FakeGitRunner {
  /** Every invocation received, in order. */
  readonly calls: Array<{ args: readonly string[]; cwd: string }> = [];

  private readonly queue: GitResult[] = [];

  constructor(script: readonly GitResult[] = []) {
    this.queue.push(...script);
  }

  /** Append a scripted result. */
  enqueue(result: GitResult): void {
    this.queue.push(result);
  }

  /** Number of scripted results still queued. */
  get pending(): number {
    return this.queue.length;
  }

  async run(args: readonly string[], options: { cwd: string }): Promise<GitResult> {
    this.calls.push({ args: [...args], cwd: options.cwd });
    const next = this.queue.shift();
    if (next === undefined) {
      return { stdout: '', stderr: 'FakeGitRunner script is empty.', exitCode: 1 };
    }
    return next;
  }

  /** Adapter so the fake can be injected wherever a {@link GitRunner} fits. */
  get runner(): GitRunner {
    return (args, options) => this.run(args, options);
  }
}

/** Build a git result with sensible defaults; override only what the test needs. */
export function createGitResult(overrides?: Partial<GitResult>): GitResult {
  return {
    stdout: overrides?.stdout ?? '',
    stderr: overrides?.stderr ?? '',
    exitCode: overrides?.exitCode ?? 0,
  };
}

/** Runs an npm script in a directory (`npm run <script>`); injectable for tests. */
export type ScriptRunner = (dir: string, script: string) => { ok: boolean; output: string } | Promise<{ ok: boolean; output: string }>;

/**
 * Default {@link ScriptRunner}: `npm run <script>` without a shell or blocking, with the
 * Headroom-bypassing `ANTHROPIC_BASE_URL` removed from the env (as the flight's verify does).
 */
export function spawnScriptRunner(dir: string, script: string): Promise<{ ok: boolean; output: string }> {
  return npmRunAsync(dir, script, 5 * 60 * 1000);
}

/** The generated legacy inventory: a conflict only here is resolved by regenerating it. */
export const LEGACY_INVENTORY_PATH = 'docs/legacy-inventory.md';
/** npm script that regenerates {@link LEGACY_INVENTORY_PATH}. */
export const LEGACY_INVENTORY_SCRIPT = 'inventory:legacy';

/** Result of {@link WorktreeManager.mergeBase}. */
export interface BaseMergeResult {
  /** `clean`: the base is merged in and committed; `conflict`: nothing changed (merge aborted). */
  status: 'clean' | 'conflict';
  /** Files that conflicted and were left for the worker (empty when clean). */
  conflicted: string[];
  /** Generated files whose conflict was resolved automatically (regenerated). */
  regenerated: string[];
  /** Short human-readable summary for logs and comments. */
  detail: string;
}

/** Result of {@link WorktreeManager.rebaseOnBase}. */
export interface BaseRebaseResult {
  /**
   * `rebased`: the branch now sits on the current main; `unchanged`: nothing to do (already on
   * main, or not local mode); `drift`: main conflicts, the rebase was aborted and the branch is as it was.
   */
  status: 'rebased' | 'unchanged' | 'drift';
  /** Files that conflicted (only the commit that stopped the rebase; empty unless drift). */
  conflicted: string[];
  /** The branch HEAD before the rebase. */
  branchBefore: string;
  /** The branch HEAD after the rebase (equals `branchBefore` unless rebased). */
  branchAfter: string;
  /** The main commit the branch was based on before the rebase (the old merge-base). */
  baseBefore: string;
  /** The main tip the branch was rebased onto. */
  mainCommit: string;
  /** Short human-readable summary for logs and comments. */
  detail: string;
}

/** Typed failure codes for worktree operations. */
export type WorktreeErrorCode =
  | 'InvalidIssueNumber'
  | 'EmptyMessage'
  | 'AlreadyExists'
  | 'NotFound'
  | 'DirtyWorktree'
  | 'UnpushedChanges'
  | 'UnsafePath'
  | 'GitFailed';

/** Typed worktree failure. */
export class WorktreeError extends Error {
  readonly code: WorktreeErrorCode;

  constructor(code: WorktreeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'WorktreeError';
    this.code = code;
  }
}

/** Branch name for an issue's worktree. */
export function branchForIssue(issueNumber: number): string {
  return `genesis/issue-${issueNumber}`;
}

/** Files an issue's branch changed since it left the base, committed or not yet pushed; empty when there is no branch or git cannot tell. */
export function branchChangedFiles(repoRoot: string, issueNumber: number, base = 'main'): string[] {
  const branch = branchForIssue(issueNumber);
  try {
    const mergeBase = execFileSync('git', ['merge-base', branch, base], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const out = execFileSync('git', ['diff', '--name-only', mergeBase, branch], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  } catch {
    return [];
  }
}

/** Directory name for an issue's worktree inside the worktrees folder. */
export function dirNameForIssue(issueNumber: number): string {
  return `issue-${issueNumber}`;
}

/**
 * Parse an issue number back out of a branch (`genesis/issue-<n>`) or a
 * worktree directory name (`issue-<n>`); `null` when it does not match.
 */
export function parseIssueNumber(ref: string): number | null {
  const match = /(?:^|\/)issue-(\d+)$/.exec(ref.trim());
  if (match?.[1] === undefined) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** True when `target` resolves to a location strictly inside `dir`. */
export function isPathInsideDir(dir: string, target: string): boolean {
  const resolvedDir = path.resolve(dir);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedDir, resolvedTarget);
  if (relative === '' || relative === '.' || path.isAbsolute(relative)) {
    return false;
  }
  const segments = relative.split(path.sep);
  if (segments[0] === '..') {
    return false;
  }
  if (process.platform === 'win32') {
    // Windows paths are case-insensitive: compare the resolved absolute
    // forms so `C:\Work` and `c:\work` count as the same location.
    if (resolvedTarget.toLowerCase() === resolvedDir.toLowerCase()) {
      return false;
    }
    if (!resolvedTarget.toLowerCase().startsWith(resolvedDir.toLowerCase() + path.sep)) {
      return false;
    }
  }
  return true;
}

/**
 * Throw `UnsafePath` unless `target` is strictly inside `dir`. Exported so
 * the boundary rule ("only ever deletes paths inside the configured
 * worktrees folder") is unit-testable without touching git.
 */
export function assertPathInsideDir(dir: string, target: string): void {
  if (!isPathInsideDir(dir, target)) {
    throw new WorktreeError(
      'UnsafePath',
      `Refusing to touch "${target}": it is not inside the worktrees folder "${dir}".`,
    );
  }
}

function assertValidIssueNumber(issueNumber: number): void {
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new WorktreeError(
      'InvalidIssueNumber',
      `Invalid issue number "${String(issueNumber)}": expected a positive integer.`,
    );
  }
}

/** Worktrees-folder settings. A future config loader can populate these. */
export interface WorktreesConfig {
  /** Absolute (or cwd-relative) path of the main repository checkout. */
  repoRoot: string;
  /** Folder worktrees live in, e.g. `<repo>/.genesis/worktrees`. Set by config. */
  worktreesDir: string;
  /** Branch new issue branches start from. Defaults to `main`. */
  defaultBranch?: string;
  /** Remote to push to. Defaults to `origin`. */
  remote?: string;
}

/** Options for {@link WorktreeManager}. */
export interface WorktreeManagerOptions extends WorktreesConfig {
  /** Git runner override (tests). Defaults to spawning real git. */
  runner?: GitRunner;
  /** npm script runner override (tests). Defaults to {@link spawnScriptRunner}. */
  scriptRunner?: ScriptRunner;
  /**
   * Local-first (the local board): branches start from the local default branch, diffs are
   * against it, and nothing is pushed or fetched per issue; flights push `main` instead.
   */
  local?: boolean;
}

/** One entry of `git worktree list`. */
export interface WorktreeInfo {
  /** Absolute path of the worktree checkout. */
  path: string;
  /** Current commit, if reported. */
  commit: string | null;
  /** Checked-out branch short name (`main`, `genesis/issue-6`), if any. */
  branch: string | null;
  /** Parsed issue number for `genesis/issue-<n>` / `issue-<n>`, else null. */
  issueNumber: number | null;
  bare: boolean;
}

/** Handle returned by `create()`. */
export interface CreatedWorktree {
  issueNumber: number;
  branch: string;
  path: string;
}

/**
 * One worktree per issue, with safe cleanup.
 *
 * `commitAll`/`push` take the issue number explicitly so a single manager
 * serves every issue in the factory; the names match the issue spec.
 */
export class WorktreeManager {
  private readonly repoRoot: string;
  private readonly worktreesDir: string;
  private readonly defaultBranch: string;
  private readonly remote: string;
  private readonly runner: GitRunner;

  constructor(options: WorktreeManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.worktreesDir = path.resolve(options.worktreesDir);
    this.defaultBranch = options.defaultBranch ?? 'main';
    this.remote = options.remote ?? 'origin';
    this.runner = options.runner ?? spawnGitRunner;
    this.local = options.local ?? false;
    this.scriptRunner = options.scriptRunner ?? spawnScriptRunner;
  }

  private readonly local: boolean;
  private readonly scriptRunner: ScriptRunner;

  /** Absolute path of the worktree for an issue (validated, inside the folder). */
  worktreePath(issueNumber: number): string {
    assertValidIssueNumber(issueNumber);
    const target = path.join(this.worktreesDir, dirNameForIssue(issueNumber));
    assertPathInsideDir(this.worktreesDir, target);
    return target;
  }

  /**
   * Create a worktree for an issue: branch `genesis/issue-<n>` based on the
   * freshest default-branch ref (the remote tracking ref when it exists,
   * else the local default branch), checked out under the worktrees folder.
   * Reuses the branch when it already exists (e.g. after a prior cleanup,
   * which keeps the branch); a branch that exists only on the remote is
   * checked out from there.
   *
   * A worktree git still tracks for the issue throws `AlreadyExists`, unless
   * `resume` is set: then it is returned as is, uncommitted work included.
   * The issue runner resumes, because a worktree left by a previous Genesis
   * process (stopped or restarted mid-run) is the work to continue.
   *
   * `startFrom` starts a new branch from that branch instead (a part of a visual
   * set builds on the set branch); an existing branch is reused as is.
   */
  async create(issueNumber: number, options: { resume?: boolean; startFrom?: string } = {}): Promise<CreatedWorktree> {
    assertValidIssueNumber(issueNumber);
    const branch = branchForIssue(issueNumber);
    const target = this.worktreePath(issueNumber);

    let exists = true;
    try {
      statSync(target);
    } catch {
      exists = false;
    }
    if (exists) {
      const registered = (await this.list()).find((w) => path.resolve(w.path) === path.resolve(target));
      if (registered && options.resume && registered.branch === branch) {
        return { issueNumber, branch, path: target };
      }
      if (registered) {
        throw new WorktreeError(
          'AlreadyExists',
          `Worktree for issue ${issueNumber} already exists at "${target}".`,
        );
      }
      // A leftover folder git no longer tracks (on Windows, cleanup can leave a
      // node_modules workspace link behind). The branch keeps the work; clear it.
      rmSync(target, { recursive: true, force: true });
    }

    mkdirSync(this.worktreesDir, { recursive: true });

    if (this.local) {
      // Local-first: the local default branch is the master copy; no fetch, no remote branches.
      await this.exec(['rev-parse', '--verify', this.defaultBranch], this.repoRoot);
      if (await this.refExists(`refs/heads/${branch}`)) {
        await this.exec(['worktree', 'add', target, branch], this.repoRoot);
      } else {
        await this.exec(['worktree', 'add', target, '-b', branch, options.startFrom ?? this.defaultBranch], this.repoRoot);
      }
      return { issueNumber, branch, path: target };
    }

    // Best-effort freshness: a fetch failure (offline, no remote) must not
    // block local work; creation falls back to the local default branch.
    await this.tryExec(['fetch', this.remote, this.defaultBranch], this.repoRoot);

    const remoteRef = `refs/remotes/${this.remote}/${this.defaultBranch}`;
    const startPoint = (await this.refExists(remoteRef))
      ? `${this.remote}/${this.defaultBranch}`
      : this.defaultBranch;
    if (startPoint === this.defaultBranch) {
      // Local fallback: surface a clear error instead of git's raw "unknown revision".
      await this.exec(['rev-parse', '--verify', startPoint], this.repoRoot);
    }

    // A branch already pushed (a PR's head) is the work to continue, not a fresh branch from main.
    await this.tryExec(['fetch', this.remote, branch], this.repoRoot);
    const remoteBranch = `${this.remote}/${branch}`;

    if (await this.refExists(`refs/heads/${branch}`)) {
      // A local branch left by an earlier run may be behind the pushed one (a later
      // run pushed more): fast-forward it first, or the next push is rejected.
      if (
        (await this.refExists(`refs/remotes/${remoteBranch}`)) &&
        (await this.tryExec(['merge-base', '--is-ancestor', branch, remoteBranch], this.repoRoot)) !== null
      ) {
        await this.tryExec(['branch', '-f', branch, remoteBranch], this.repoRoot);
      }
      await this.exec(['worktree', 'add', target, branch], this.repoRoot);
    } else if (await this.refExists(`refs/remotes/${remoteBranch}`)) {
      await this.exec(['worktree', 'add', target, '-b', branch, remoteBranch], this.repoRoot);
    } else {
      await this.exec(['worktree', 'add', target, '-b', branch, options.startFrom ?? startPoint], this.repoRoot);
    }
    return { issueNumber, branch, path: target };
  }

  /** Create branch `name` at `from` (the default branch) unless it exists; true when created. */
  async ensureBranch(name: string, from: string = this.defaultBranch): Promise<boolean> {
    if (await this.refExists(`refs/heads/${name}`)) return false;
    await this.exec(['branch', name, from], this.repoRoot);
    return true;
  }

  /** List every registered worktree, with issue numbers parsed where possible. */
  async list(): Promise<WorktreeInfo[]> {
    const stdout = await this.exec(['worktree', 'list', '--porcelain'], this.repoRoot);
    return parseWorktreeList(stdout);
  }

  /**
   * Stage everything and commit in an issue's worktree. Clean trees are a
   * no-op returning `{ committed: false }` instead of failing.
   */
  async commitAll(
    issueNumber: number,
    message: string,
    options?: { authorName?: string; authorEmail?: string },
  ): Promise<{ committed: boolean; commit: string | null }> {
    assertValidIssueNumber(issueNumber);
    if (message.trim() === '') {
      throw new WorktreeError('EmptyMessage', 'Commit message must not be empty.');
    }
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);
    // A worker's review request (.genesis-review/) is for the owner, never part of the change.
    // The artist's design (.genesis-design/) is for the worker to read, never part of the change.
    await this.exec(['add', '-A', '--', '.', ':(exclude).genesis-review', ':(exclude).genesis-design'], target);
    const status = await this.exec(['status', '--porcelain=v1', '--', '.', ':(exclude).genesis-review', ':(exclude).genesis-design'], target);
    if (status.trim() === '') {
      return { committed: false, commit: null };
    }
    const commitArgs = ['commit', '-m', message];
    if (options?.authorName !== undefined) {
      commitArgs.splice(1, 0, '-c', `user.name=${options.authorName}`);
    }
    if (options?.authorEmail !== undefined) {
      commitArgs.splice(1, 0, '-c', `user.email=${options.authorEmail}`);
    }
    await this.exec(commitArgs, target);
    const commit = (await this.exec(['rev-parse', 'HEAD'], target)).trim();
    return { committed: true, commit };
  }

  /** Push an issue's branch to the remote, setting the upstream. */
  async push(issueNumber: number): Promise<{ branch: string; remote: string }> {
    assertValidIssueNumber(issueNumber);
    const branch = branchForIssue(issueNumber);
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);
    // Local-first: branches stay on this PC; the flight pushes main.
    if (this.local) return { branch, remote: 'local' };
    if ((await this.tryExec(['push', '-u', this.remote, branch], target)) === null) {
      // Usually the remote branch moved on (an earlier run, or a branch update from
      // main): bring its commits in and push once more. A conflict stops here.
      await this.exec(['fetch', this.remote, branch], target);
      if ((await this.tryExec(['merge', '--no-edit', `${this.remote}/${branch}`], target)) === null) {
        await this.tryExec(['merge', '--abort'], target);
        throw new WorktreeError(
          'GitFailed',
          `git push ${branch} was rejected and merging ${this.remote}/${branch} conflicts; resolve it in "${target}".`,
        );
      }
      await this.exec(['push', '-u', this.remote, branch], target);
    }
    return { branch, remote: this.remote };
  }

  /**
   * Committed changes on an issue's branch since it left the default branch
   * (`git diff <base>...HEAD`), i.e. what its pull request shows. The base is
   * the remote tracking ref when it exists, else the local default branch.
   */
  async diff(issueNumber: number): Promise<string> {
    assertValidIssueNumber(issueNumber);
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);
    const remoteRef = `refs/remotes/${this.remote}/${this.defaultBranch}`;
    const base = !this.local && (await this.refExists(remoteRef))
      ? `${this.remote}/${this.defaultBranch}`
      : this.defaultBranch;
    return this.exec(['diff', `${base}...HEAD`], target);
  }

  /**
   * Bring the issue's branch up to date with the base before work starts: commit anything left
   * uncommitted (kept as a commit), then {@link mergeBase}. A ticket picked again otherwise
   * continued on a branch days behind main (2026-10-08).
   */
  async updateFromBase(issueNumber: number): Promise<BaseMergeResult> {
    await this.commitAll(issueNumber, `Genesis: work in progress on #${issueNumber} (kept before updating from main)`);
    return this.mergeBase(issueNumber);
  }

  /**
   * Merge the default branch into an issue's branch, in its worktree (an approved branch
   * that conflicts with the base: docs/local-first-workflow.md). Local mode merges the
   * local default branch (ahead of GitHub between flights), never the remote; GitHub mode
   * fetches and merges the remote tracking ref when it exists.
   *
   * Changes left uncommitted in the worktree (a regenerated doc, files written by the
   * verify) are committed first so the merge starts from a clean tree; gitignored files
   * stay untouched. If that commit fails, no merge is attempted and a `conflict` result
   * with `conflicted: []` reports it (the files stay staged, HEAD is unchanged).
   *
   * A conflict only in the generated {@link LEGACY_INVENTORY_PATH} is resolved by taking
   * the base's side and regenerating it (`npm run inventory:legacy`), then committing.
   * Any other conflict (or a failed regeneration) aborts the merge, leaving the branch as
   * it was, and reports the conflicted files.
   */
  async mergeBase(issueNumber: number): Promise<BaseMergeResult> {
    assertValidIssueNumber(issueNumber);
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);
    try {
      await this.commitAll(issueNumber, `Genesis: work on #${issueNumber} (kept before merging ${this.defaultBranch})`);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).trim().split(/\r?\n/)[0]?.slice(0, 200) ?? '';
      return {
        status: 'conflict',
        conflicted: [],
        regenerated: [],
        detail: `could not commit uncommitted changes in the worktree before merging ${this.defaultBranch}; no merge was attempted: ${reason}`,
      };
    }
    let base = this.defaultBranch;
    if (!this.local) {
      await this.tryExec(['fetch', this.remote, this.defaultBranch], target);
      if (await this.refExists(`refs/remotes/${this.remote}/${this.defaultBranch}`)) {
        base = `${this.remote}/${this.defaultBranch}`;
      }
    }

    const merge = await this.runner(['merge', '--no-edit', base], { cwd: target }).catch(
      (error: unknown): GitResult => ({ stdout: '', stderr: String(error), exitCode: 1 }),
    );
    if (merge.exitCode === 0) {
      return { status: 'clean', conflicted: [], regenerated: [], detail: `merged ${base} cleanly` };
    }

    const unmerged = (await this.tryExec(['diff', '--name-only', '--diff-filter=U'], target))?.stdout ?? '';
    const conflicted = unmerged.split(/\r?\n/).map((f) => f.trim()).filter((f) => f !== '');
    if (conflicted.length === 1 && conflicted[0] === LEGACY_INVENTORY_PATH) {
      // Generated file: take the base's version, then rebuild it from the merged tree.
      await this.exec(['checkout', '--theirs', '--', LEGACY_INVENTORY_PATH], target);
      const regen = await this.scriptRunner(target, LEGACY_INVENTORY_SCRIPT);
      if (regen.ok) {
        await this.exec(['add', '-A'], target);
        await this.exec(['commit', '--no-edit', '--no-verify'], target);
        return {
          status: 'clean',
          conflicted: [],
          regenerated: [LEGACY_INVENTORY_PATH],
          detail: `merged ${base}; ${LEGACY_INVENTORY_PATH} conflicted and was regenerated`,
        };
      }
      await this.tryExec(['merge', '--abort'], target);
      return {
        status: 'conflict',
        conflicted,
        regenerated: [],
        detail: `merging ${base} conflicts in ${LEGACY_INVENTORY_PATH} and \`npm run ${LEGACY_INVENTORY_SCRIPT}\` failed: ${regen.output.slice(-500)}`,
      };
    }

    await this.tryExec(['merge', '--abort'], target);
    const what = conflicted.length > 0 ? `conflicts in ${conflicted.join(', ')}` : `failed: ${(merge.stderr || merge.stdout).trim()}`;
    return { status: 'conflict', conflicted, regenerated: [], detail: `merging ${base} ${what}` };
  }

  /**
   * Rebase an issue's branch onto the local default branch, right before its full check, so
   * the check runs on the code that will land (main moves on while a ticket is built). Local
   * mode only; GitHub mode reports `unchanged`. Leftovers are committed first, as in
   * {@link mergeBase}. A conflict aborts the rebase and puts the branch back as it was
   * (`drift`, with the files of the commit that stopped it).
   */
  async rebaseOnBase(issueNumber: number): Promise<BaseRebaseResult> {
    assertValidIssueNumber(issueNumber);
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);
    await this.commitAll(issueNumber, `Genesis: work on #${issueNumber} (kept before rebasing on ${this.defaultBranch})`);
    const branchBefore = (await this.exec(['rev-parse', 'HEAD'], target)).trim();
    const mainCommit = (await this.exec(['rev-parse', this.defaultBranch], target)).trim();
    const baseBefore = (await this.tryExec(['merge-base', 'HEAD', this.defaultBranch], target))?.stdout.trim() || mainCommit;
    const result = (status: BaseRebaseResult['status'], detail: string, extra?: Partial<BaseRebaseResult>): BaseRebaseResult => ({
      status, conflicted: [], branchBefore, branchAfter: branchBefore, baseBefore, mainCommit, detail, ...extra,
    });
    if (!this.local) return result('unchanged', 'not in local mode: no rebase');
    if (baseBefore === mainCommit) return result('unchanged', `already on ${this.defaultBranch}`);

    const rebase = await this.runner(['rebase', this.defaultBranch], { cwd: target }).catch(
      (error: unknown): GitResult => ({ stdout: '', stderr: String(error), exitCode: 1 }),
    );
    if (rebase.exitCode === 0) {
      const branchAfter = (await this.exec(['rev-parse', 'HEAD'], target)).trim();
      return result('rebased', `rebased onto ${this.defaultBranch}`, { branchAfter });
    }

    // List the files before aborting: the abort clears the unmerged state.
    const unmerged = (await this.tryExec(['diff', '--name-only', '--diff-filter=U'], target))?.stdout ?? '';
    const conflicted = unmerged.split(/\r?\n/).map((f) => f.trim()).filter((f) => f !== '');
    await this.tryExec(['rebase', '--abort'], target);
    const head = (await this.tryExec(['rev-parse', 'HEAD'], target))?.stdout.trim();
    if (head !== branchBefore) await this.tryExec(['reset', '--hard', branchBefore], target);
    const what = conflicted.length > 0 ? `conflicts in ${conflicted.join(', ')}` : `failed: ${(rebase.stderr || rebase.stdout).trim().slice(0, 200)}`;
    return result('drift', `rebasing onto ${this.defaultBranch} ${what}`, { conflicted });
  }

  /**
   * Point an issue's branch at the base again, dropping what it held: a drift revert
   * is retried on a fresh branch. Local mode uses the local default branch (ahead of
   * GitHub between flights); GitHub mode the freshly fetched remote tracking ref.
   * The worktree must be removed first: git refuses to move a checked-out branch.
   */
  async resetBranchToBase(issueNumber: number): Promise<void> {
    assertValidIssueNumber(issueNumber);
    const branch = branchForIssue(issueNumber);
    let start = this.defaultBranch;
    if (!this.local) {
      await this.tryExec(['fetch', this.remote, this.defaultBranch], this.repoRoot);
      if (await this.refExists(`refs/remotes/${this.remote}/${this.defaultBranch}`)) start = `${this.remote}/${this.defaultBranch}`;
    }
    await this.exec(['rev-parse', '--verify', start], this.repoRoot);
    await this.exec(['branch', '-f', branch, start], this.repoRoot);
  }

  /**
   * Remove an issue's worktree. Refuses when the worktree has uncommitted
   * changes (`DirtyWorktree`) or commits the remote does not have yet
   * (`UnpushedChanges`), unless `force` is passed. `force` never bypasses
   * the inside-folder check, and the branch ref itself is kept, so committed
   * work always survives cleanup in the main repo.
   */
  async remove(
    issueNumber: number,
    options?: { force?: boolean },
  ): Promise<{ removed: boolean; path: string }> {
    assertValidIssueNumber(issueNumber);
    const force = options?.force ?? false;
    const target = this.worktreePath(issueNumber);
    await this.requireRegistered(target);

    let dirMissing = false;
    try {
      statSync(target);
    } catch {
      dirMissing = true;
    }

    if (!dirMissing && !force) {
      const status = await this.exec(['status', '--porcelain=v1'], target);
      if (status.trim() !== '') {
        throw new WorktreeError(
          'DirtyWorktree',
          `Refusing to remove the worktree for issue ${issueNumber}: it has uncommitted changes. Commit or stash them, or pass force.`,
        );
      }
      // Local-first: the branch keeps the commits and is never pushed per issue.
      const unpushed = this.local
        ? '0'
        : await this.exec(['rev-list', '--count', 'HEAD', '--not', `--remotes=${this.remote}`, '--'], target);
      if (Number.parseInt(unpushed.trim(), 10) > 0) {
        throw new WorktreeError(
          'UnpushedChanges',
          `Refusing to remove the worktree for issue ${issueNumber}: it has commits not on ${this.remote}. Push them, or pass force.`,
        );
      }
    }

    await this.exec(['worktree', 'remove', ...(force ? ['--force'] : []), target], this.repoRoot);
    return { removed: true, path: target };
  }

  private async exec(args: string[], cwd: string): Promise<string> {
    let result: GitResult;
    try {
      result = await this.runner(args, { cwd });
    } catch (error) {
      throw new WorktreeError('GitFailed', `git ${args.join(' ')} failed to run.`, {
        cause: error,
      });
    }
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim() || 'unknown error';
      throw new WorktreeError('GitFailed', `git ${args.join(' ')} failed: ${detail}`);
    }
    return result.stdout;
  }

  private async tryExec(args: string[], cwd: string): Promise<GitResult | null> {
    try {
      const result = await this.runner(args, { cwd });
      return result.exitCode === 0 ? result : null;
    } catch {
      return null;
    }
  }

  private async refExists(ref: string): Promise<boolean> {
    const result = await this.tryExec(['rev-parse', '--verify', ref], this.repoRoot);
    return result !== null;
  }

  private async requireRegistered(target: string): Promise<void> {
    const infos = await this.list();
    if (!infos.some((info) => samePath(info.path, target))) {
      throw new WorktreeError(
        'NotFound',
        `No registered worktree at "${target}". Only registered worktrees inside the worktrees folder can be managed.`,
      );
    }
  }
}

/** Parse `git worktree list --porcelain` output. Exported for testing. */
export function parseWorktreeList(stdout: string): WorktreeInfo[] {
  const infos: WorktreeInfo[] = [];
  let current: {
    path?: string;
    commit?: string;
    branch?: string;
    bare?: boolean;
  } | null = null;
  const flush = (): void => {
    if (current?.path !== undefined) {
      const branch = current.branch ?? null;
      const fromBranch = branch === null ? null : parseIssueNumber(branch);
      const fromDir = parseIssueNumber(path.basename(current.path));
      infos.push({
        path: current.path,
        commit: current.commit ?? null,
        branch,
        issueNumber: fromBranch ?? fromDir,
        bare: current.bare ?? false,
      });
    }
    current = null;
  };
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length).trim() };
    } else if (current !== null && line.startsWith('HEAD ')) {
      current.commit = line.slice('HEAD '.length).trim() || undefined;
    } else if (current !== null && line.startsWith('branch ')) {
      const full = line.slice('branch '.length).trim();
      current.branch = full.startsWith('refs/heads/') ? full.slice('refs/heads/'.length) : full;
    } else if (current !== null && line.trim() === 'bare') {
      current.bare = true;
    } else if (line.trim() === '') {
      flush();
    }
  }
  flush();
  return infos;
}

function samePath(a: string, b: string): boolean {
  const resolvedA = path.resolve(a);
  const resolvedB = path.resolve(b);
  if (resolvedA === resolvedB) {
    return true;
  }
  return process.platform === 'win32' && resolvedA.toLowerCase() === resolvedB.toLowerCase();
}
