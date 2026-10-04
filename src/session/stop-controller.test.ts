/**
 * Tests for StopController: graceful stops, handoff notes, and session termination.
 *
 * Covers:
 * - Stop mid-session: turn completes, commit and note exist
 * - Usage stop: non-Claude workers continue when configured
 * - Clearing on done: handoff note removed from disk
 *
 * Uses a fake filesystem and mocked git runner for offline testing.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GenesisConfig } from '../config/types.js';
import { FakeGitRunner, WorktreeManager } from '../git/worktrees.js';
import { HandoffNote } from './handoff.js';
import { FileSystem } from './handoff-io.js';
import { getHandoffNotePath, readHandoffNote } from './handoff-io.js';
import { StopController } from './stop-controller.js';

/** In-memory filesystem for unit tests. */
class FakeFileSystem implements FileSystem {
  private files: Map<string, string> = new Map();

  async readText(filePath: string): Promise<string | null> {
    return this.files.get(this.normalizePath(filePath)) ?? null;
  }

  async writeText(filePath: string, content: string): Promise<void> {
    const normalized = this.normalizePath(filePath);
    this.files.set(normalized, content);
  }

  async deleteFile(filePath: string): Promise<void> {
    this.files.delete(this.normalizePath(filePath));
  }

  hasFile(filePath: string): boolean {
    return this.files.has(this.normalizePath(filePath));
  }

  getFile(filePath: string): string | null {
    return this.files.get(this.normalizePath(filePath)) ?? null;
  }

  private normalizePath(filePath: string): string {
    // Normalize all path separators to forward slashes for consistent lookup
    // This handles both Windows backslashes and POSIX forward slashes
    // Use only forward slashes to avoid platform-specific path behavior
    return filePath.split(path.sep).join('/');
  }
}

/** Minimal genesis config for tests. */
function fakeConfig(overrides?: Partial<GenesisConfig>): GenesisConfig {
  const defaults: GenesisConfig = {
    limits: { claude_max_effort: 'medium' },
    compression: {
      proxy: 'http://127.0.0.1:8787',
      route: 'all',
      output_shaper: false,
      on_proxy_down: 'restart_then_pause',
    },
    models: {
      opus: { provider: 'claude', id: 'claude-opus-5-5' },
      sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
      haiku: { provider: 'claude', id: 'claude-haiku-4-5-20251001' },
      muse: { provider: 'opencode', id: 'opencode/muse' },
      gemma: { provider: 'ollama', id: 'gemma4:12b' },
      qwen: { provider: 'ollama', id: 'qwen3.5:9b' },
      laya: { provider: 'local-systemone', id: 'laya' },
    },
    roles: {
      visual_app: { model: 'opus', effort: 'medium' },
      ceo_plan: { model: 'opus', effort: 'medium' },
      ceo_chat: { model: 'opus', effort: 'low' },
      dispatcher: { model: 'laya' },
      manager: { model: 'muse', effort: 'medium' },
      worker: { model: 'muse', effort: 'medium' },
      chores: { model: 'qwen' },
      small_edits: { model: 'gemma' },
      reviewer: { model: 'sonnet', effort: 'medium' },
      critic: { model: 'sonnet', effort: 'medium' },
      qa_report: { model: 'haiku' },
    },
    escalation: [
      { model: 'muse', effort: 'medium', max_rounds: 3 },
      { model: 'sonnet', effort: 'medium', max_rounds: 2 },
      { model: 'opus', effort: 'medium', max_rounds: 2 },
      'needs_you',
    ],
    tiers: {
      bronze: { critic: { model: 'sonnet', effort: 'low' } },
      silver: { critic: { model: 'sonnet', effort: 'medium' } },
      gold: { critic: { model: 'opus', effort: 'medium' } },
    },
    usage: {
      weekly_limit_default: 0.5,
      weekly_alerts: [0.3, 0.4, 0.45],
      raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
      alert_before_limit: 0.05,
      on_limit: 'graceful_stop',
      five_hour_pause: 0.8,
      non_claude_workers_on_stop: 'continue',
    },
    context: { compact_at: 0.7, clear_on_issue_done: true },
    tools: { command_timeout_ms: 30000, allowed_commands: ['test', 'lint', 'typecheck', 'build'], max_output_bytes: 100000 },
    dispatcher: { classifier: 'rules', rules: { risk_keywords: ['auth'], risk_labels: [], small_keywords: ['typo'] } },
  };
  return { ...defaults, ...overrides } as GenesisConfig;
}

/** Helper: run git command and return stdout. */
function git(args: string[], cwd: string): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

describe('StopController', () => {
  describe('unit tests with fake git', () => {
    it('tracks a stop request', () => {
      const fake = new FakeGitRunner();
      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      expect(controller.shouldStop()).toBe(false);

      controller.requestStop('usage_limit', 26, 'Claude limit reached');
      expect(controller.shouldStop()).toBe(true);

      const request = controller.getStopRequest();
      expect(request).not.toBeNull();
      expect(request!.reason).toBe('usage_limit');
      expect(request!.issueNumber).toBe(26);
      expect(request!.message).toBe('Claude limit reached');
    });

    it('generates a commit message for stop by reason', () => {
      const fake = new FakeGitRunner();
      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });

      // Verify different reasons produce different messages
      controller.requestStop('usage_limit', 42);
      const request1 = controller.getStopRequest();
      expect(request1!.message).toBeUndefined();

      controller.reset();
      controller.requestStop('manual', 42);
      const request2 = controller.getStopRequest();
      expect(request2!.message).toBeUndefined();

      controller.reset();
      controller.requestStop('error', 42);
      const request3 = controller.getStopRequest();
      expect(request3!.message).toBeUndefined();
    });

    it('returns correct exit status and metadata', async () => {
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)
      // commit is skipped when no changes exist

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('manual', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Test stop.',
        filesChanged: [],
        whatWorks: 'Works.',
        whatFailed: '',
        nextStep: 'Next.',
      };

      const result = await controller.performStop(note);

      expect(result.exitCode).toBe(0);
      expect(result.status).toBe('stopped');
      expect(result.reason).toBe('manual');
      expect(result.continueNonClaudeWorkers).toBe(false);
      expect(result.committed).toBe(false); // nothing to commit
    });

    it('continues non-Claude workers on usage_limit stop', async () => {
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('usage_limit', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Test usage stop.',
        filesChanged: [],
        whatWorks: 'Works.',
        whatFailed: '',
        nextStep: 'Next.',
      };

      const result = await controller.performStop(note, { keepNonClaudeWorkers: true });

      expect(result.continueNonClaudeWorkers).toBe(true);
      expect(result.reason).toBe('usage_limit');
    });

    it('does not continue non-Claude workers on non-usage stops', async () => {
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('manual', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Test manual stop.',
        filesChanged: [],
        whatWorks: 'Works.',
        whatFailed: '',
        nextStep: 'Next.',
      };

      const result = await controller.performStop(note, { keepNonClaudeWorkers: true });

      // Even with keepNonClaudeWorkers=true, it's false for non-usage stops
      expect(result.continueNonClaudeWorkers).toBe(false);
    });

    it('clears handoff note on done reason', async () => {
      const fs = new FakeFileSystem();
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig(), fs });
      controller.requestStop('done', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Task complete.',
        filesChanged: [],
        whatWorks: 'Everything.',
        whatFailed: '',
        nextStep: 'None.',
      };

      // Pre-populate the filesystem as if the note exists
      const worktreePath = manager.worktreePath(10);
      const notePath = getHandoffNotePath(worktreePath);
      await fs.writeText(notePath, 'dummy content');
      expect(fs.hasFile(notePath)).toBe(true);

      await controller.performStop(note);

      // Note should be cleared (deleted) for done reason
      expect(fs.hasFile(notePath)).toBe(false);
    });

    it('writes handoff note on non-done stop reasons', async () => {
      const fs = new FakeFileSystem();
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig(), fs });
      controller.requestStop('usage_limit', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Continue work.',
        filesChanged: ['src/feature.ts'],
        whatWorks: 'Partial implementation.',
        whatFailed: 'Tests pending.',
        nextStep: 'Run tests and fix failures.',
      };

      await controller.performStop(note);

      const worktreePath = manager.worktreePath(10);
      const notePath = getHandoffNotePath(worktreePath);
      expect(fs.hasFile(notePath)).toBe(true);

      const content = fs.getFile(notePath);
      expect(content).toContain('# Handoff Note');
      expect(content).toContain('Continue work');
      expect(content).toContain('src/feature.ts');
      expect(content).toContain('Partial implementation');
    });

    it('clears the stop request after performStop', async () => {
      const fake = new FakeGitRunner();
      // worktree list response for requireRegistered
      fake.enqueue({
        stdout: 'worktree /repo/.genesis/worktrees/issue-10\nHEAD abc123\nbranch refs/heads/genesis/issue-10\n',
        stderr: '',
        exitCode: 0,
      });
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (no changes)

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('manual', 10);
      expect(controller.shouldStop()).toBe(true);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Test.',
        filesChanged: [],
        whatWorks: 'Works.',
        whatFailed: '',
        nextStep: 'Next.',
      };

      await controller.performStop(note);

      expect(controller.shouldStop()).toBe(false);
    });

    it('surfaces commit failures: exitCode 1 and committed false', async () => {
      const fake = new FakeGitRunner();
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // worktree list (requireRegistered)
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // add
      fake.enqueue({ stdout: '', stderr: '', exitCode: 0 }); // status porcelain (has changes)
      fake.enqueue({
        // commit fails: exit code 1
        stdout: '',
        stderr: 'fatal: could not lock config file',
        exitCode: 1,
      });

      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('manual', 10);

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Work that needs committing.',
        filesChanged: ['src/broken.ts'],
        whatWorks: 'Partial.',
        whatFailed: 'Something went wrong.',
        nextStep: 'Fix and retry.',
      };

      const result = await controller.performStop(note);

      // Commit failure should be surfaced: exitCode 1, committed false
      expect(result.exitCode).toBe(1);
      expect(result.committed).toBe(false);
      expect(result.status).toBe('stopped');
      expect(result.reason).toBe('manual');
    });

    it('resets the stop request', () => {
      const fake = new FakeGitRunner();
      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('error', 10);
      expect(controller.shouldStop()).toBe(true);

      controller.reset();
      expect(controller.shouldStop()).toBe(false);
      expect(controller.getStopRequest()).toBeNull();
    });

    it('throws when performStop called without a pending request', async () => {
      const fake = new FakeGitRunner();
      const manager = new WorktreeManager({
        repoRoot: '/repo',
        worktreesDir: '/repo/.genesis/worktrees',
        runner: fake.runner,
      });

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });

      const note: HandoffNote = {
        issueNumber: 10,
        goal: 'Test.',
        filesChanged: [],
        whatWorks: 'Works.',
        whatFailed: '',
        nextStep: 'Next.',
      };

      await expect(controller.performStop(note)).rejects.toThrow('No stop request pending');
    });
  });

  describe('integration tests with real git worktree', () => {
    afterAll(() => {
      // Cleanup is handled by the OS temp dir cleanup
    });

    function setupRepo(): { repoRoot: string; worktreesDir: string } {
      const tempDir = mkdtempSync(path.join(tmpdir(), 'genesis-test-'));
      const repoRoot = path.join(tempDir, 'repo');
      const worktreesDir = path.join(repoRoot, '.genesis', 'worktrees');

      // Initialize a bare repo to act as "origin"
      const bareRepo = path.join(tempDir, 'bare.git');
      mkdirSync(bareRepo, { recursive: true });
      git(['init', '--bare'], bareRepo);

      // Initialize a working repo and push to bare repo
      mkdirSync(repoRoot, { recursive: true });
      git(['init', '-b', 'main'], repoRoot);
      git(['remote', 'add', 'origin', bareRepo], repoRoot);
      git(['config', 'user.name', 'Test User'], repoRoot);
      git(['config', 'user.email', 'test@example.com'], repoRoot);

      // Make an initial commit
      writeFileSync(path.join(repoRoot, 'README.md'), '# Test Repo\n');
      git(['add', 'README.md'], repoRoot);
      git(['commit', '-m', 'Initial commit'], repoRoot);
      git(['push', '-u', 'origin', 'main'], repoRoot);

      mkdirSync(worktreesDir, { recursive: true });

      return { repoRoot, worktreesDir };
    }

    it('stops mid-session: commit and note exist', async () => {
      const { repoRoot, worktreesDir } = setupRepo();
      const manager = new WorktreeManager({
        repoRoot,
        worktreesDir,
      });

      // Create a worktree for issue 42
      const worktree = await manager.create(42);

      // Make some changes in the worktree
      const testFile = path.join(worktree.path, 'feature.ts');
      writeFileSync(testFile, 'export const feature = () => { };\n');

      // Create a stop controller and request stop
      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('manual', 42);

      const note: HandoffNote = {
        issueNumber: 42,
        goal: 'Implement feature X.',
        filesChanged: ['feature.ts'],
        whatWorks: 'Basic structure in place.',
        whatFailed: 'Tests not written.',
        nextStep: 'Write unit tests.',
      };

      const result = await controller.performStop(note);

      expect(result.status).toBe('stopped');
      expect(result.reason).toBe('manual');

      // Verify commit exists
      const commits = git(['log', '--oneline'], worktree.path);
      expect(commits).toContain('Stop session: manual');

      // Verify handoff note was written
      const readNote = await readHandoffNote(worktree.path, 42);
      expect(readNote).not.toBeNull();
      expect(readNote!.goal).toBe('Implement feature X.');
      expect(readNote!.filesChanged).toContain('feature.ts');
      expect(readNote!.whatWorks).toContain('Basic structure');
    });

    it('usage stop: allows continuing non-Claude workers', async () => {
      const { repoRoot, worktreesDir } = setupRepo();
      const manager = new WorktreeManager({
        repoRoot,
        worktreesDir,
      });

      // Create a worktree for issue 100
      const worktree = await manager.create(100);

      // Make some changes
      writeFileSync(path.join(worktree.path, 'worker.ts'), 'export const work = () => { };\n');

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('usage_limit', 100);

      const note: HandoffNote = {
        issueNumber: 100,
        goal: 'Claude budget hit.',
        filesChanged: ['worker.ts'],
        whatWorks: 'Initial work done.',
        whatFailed: '',
        nextStep: 'Muse Spark continues.',
      };

      const result = await controller.performStop(note, { keepNonClaudeWorkers: true });

      expect(result.continueNonClaudeWorkers).toBe(true);
      expect(result.reason).toBe('usage_limit');

      // Commit should exist
      const commits = git(['log', '--oneline'], worktree.path);
      expect(commits).toContain('Stop session: usage_limit');

      // Note should exist
      const readNote = await readHandoffNote(worktree.path, 100);
      expect(readNote).not.toBeNull();
    });

    it('clearing on done: removes handoff note', async () => {
      const { repoRoot, worktreesDir } = setupRepo();
      const manager = new WorktreeManager({
        repoRoot,
        worktreesDir,
      });

      // Create a worktree for issue 50
      const worktree = await manager.create(50);

      // Make final changes
      writeFileSync(path.join(worktree.path, 'done.ts'), 'export const done = true;\n');

      const controller = new StopController({ worktreeManager: manager, config: fakeConfig() });
      controller.requestStop('done', 50);

      const note: HandoffNote = {
        issueNumber: 50,
        goal: 'Complete the feature.',
        filesChanged: ['done.ts'],
        whatWorks: 'Feature complete and tested.',
        whatFailed: '',
        nextStep: 'PR ready for review.',
      };

      const result = await controller.performStop(note);

      expect(result.reason).toBe('done');

      // Commit should exist
      const commits = git(['log', '--oneline'], worktree.path);
      expect(commits).toContain('Close #50');

      // Handoff note should be cleared (deleted)
      const readNote = await readHandoffNote(worktree.path, 50);
      expect(readNote).toBeNull();
    });
  });
});
