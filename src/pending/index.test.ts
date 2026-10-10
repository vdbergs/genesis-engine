import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeGitRunner, createGitResult } from '../git/worktrees.js';
import {
  PendingTracker,
  classifyCommit,
  formatPendingText,
  isUrgent,
  pendingChangeLines,
  pendingStatus,
  readPendingBaseline,
  ticketOf,
} from './index.js';

const at = new Date(2026, 9, 9, 9, 15).getTime();

describe('classifyCommit', () => {
  it('does not count docs-only or tests-only commits', () => {
    expect(classifyCommit(['docs/roadmap.md', 'README.md'])).toBe(false);
    expect(classifyCommit(['src/x.test.ts', 'client/src/hud/y.test.ts', 'client/e2e/z.spec.ts'])).toBe(false);
    expect(classifyCommit(['tools/usage-guard.py', 'tools/start-notes.md'])).toBe(false);
  });

  it('counts src/, client/src/, the config and the tools start scripts', () => {
    expect(classifyCommit(['src/pending/index.ts'])).toBe(true);
    expect(classifyCommit(['client/src/hud/hq-panel.ts'])).toBe(true);
    expect(classifyCommit(['genesis.config.yaml'])).toBe(true);
    expect(classifyCommit(['tools/start-genesis.ps1'])).toBe(true);
    expect(classifyCommit(['docs/a.md', 'src/a.ts'])).toBe(true);
  });
});

describe('urgency', () => {
  it('is urgent only for the restart-now label', () => {
    expect(isUrgent(['restart-now'])).toBe(true);
    expect(isUrgent(['Restart-Now'])).toBe(true);
    for (const label of ['bug', 'reliability', 'process', 'enhancement']) expect(isUrgent([label])).toBe(false);
    expect(isUrgent([])).toBe(false);
  });

  it('reads the ticket from the subject', () => {
    expect(ticketOf('Pending changes (#408, round 1) (#410)')).toBe(410);
    expect(ticketOf('Initial commit')).toBeNull();
  });
});

function logLine(sha: string, secs: number, subject: string, files: string[]): string {
  return `\x01${sha}\t${secs}\t${subject}\n\n${files.join('\n')}\n`;
}

describe('PendingTracker', () => {
  const secs = at / 1000;
  const labels: Record<number, string[]> = { 11: ['restart-now'], 12: ['enhancement'] };

  async function tracker(log: string, exitCode = 0): Promise<{ state: Awaited<ReturnType<PendingTracker['refresh']>>; git: FakeGitRunner }> {
    const git = new FakeGitRunner([
      createGitResult({ stdout: 'abc123\n' }),
      createGitResult({ stdout: log, exitCode }),
    ]);
    const t = new PendingTracker({ repoRoot: '.', git: git.runner, labelsOf: (n) => labels[n] ?? [] });
    await t.start();
    return { state: await t.refresh(), git };
  }

  it('saves the baseline on start, and startFrom reuses it without git', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pending-baseline-'));
    try {
      const baselinePath = join(dir, 'pending-baseline.json');
      const git = new FakeGitRunner([createGitResult({ stdout: 'abc123\n' })]);
      await new PendingTracker({ repoRoot: '.', git: git.runner, labelsOf: () => [], baselinePath }).start();
      expect(readPendingBaseline(baselinePath)).toBe('abc123');

      const later = new FakeGitRunner([createGitResult({ stdout: '' })]);
      const t = new PendingTracker({ repoRoot: '.', git: later.runner, labelsOf: () => [] });
      t.startFrom('abc123');
      await t.refresh();
      expect(later.calls[0]?.args.slice(0, 2)).toEqual(['log', 'abc123..main']);

      const failing = new FakeGitRunner([createGitResult({ exitCode: 1 })]);
      await new PendingTracker({ repoRoot: '.', git: failing.runner, labelsOf: () => [], baselinePath }).start();
      expect(readPendingBaseline(baselinePath)).toBe('abc123');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists runtime commits since the start, oldest time and urgency', async () => {
    const { state, git } = await tracker(
      logLine('b'.repeat(40), secs + 600, 'Docs (#3)', ['docs/a.md']) +
        logLine('c'.repeat(40), secs + 300, 'Fix (#1) (#11)', ['src/a.ts']) +
        logLine('d'.repeat(40), secs, 'Feature (#2) (#12)', ['client/src/b.ts']),
    );
    expect(git.calls[1]?.args.slice(0, 2)).toEqual(['log', 'abc123..main']);
    expect(state.changes.map((c) => [c.ticket, c.urgency])).toEqual([
      [11, 'urgent'],
      [12, 'routine'],
    ]);
    expect(state.oldestAt).toBe(at);
  });

  it('is due with the count and detection time, and markRestarted clears it', async () => {
    const log = logLine('c'.repeat(40), secs, 'Fix (#1)', ['src/a.ts']);
    const git = new FakeGitRunner([
      createGitResult({ stdout: 'abc123\n' }),
      createGitResult({ stdout: log }),
      createGitResult({ stdout: 'def456\n' }),
      createGitResult({ stdout: '' }),
    ]);
    let now = 5_000;
    const t = new PendingTracker({ repoRoot: '.', git: git.runner, labelsOf: () => [], now: () => now });
    await t.start();
    const state = await t.refresh();
    expect(pendingStatus(state, t.detectedAt)).toEqual({ due: true, count: 1, detectedAt: 5_000 });
    now = 9_000;
    await t.markRestarted();
    expect(t.detectedAt).toBeNull();
    expect(pendingStatus(await t.refresh(), t.detectedAt)).toEqual({ due: false, count: 0, detectedAt: null });
  });

  it('gives an empty list when git fails', async () => {
    expect((await tracker('', 128)).state).toEqual({ changes: [], oldestAt: null });
  });
});

describe('text and CEO lines', () => {
  it('carry the count and the oldest time', () => {
    expect(formatPendingText(2, at)).toBe('2 changes waiting to go live (since 09:15)');
    expect(formatPendingText(1, at)).toBe('1 change waiting to go live (since 09:15)');
    const lines = pendingChangeLines({
      changes: [
        { sha: 'a', ticket: 1, urgency: 'urgent', at },
        { sha: 'b', ticket: 2, urgency: 'routine', at: at + 1 },
      ],
      oldestAt: at,
    });
    expect(lines[0]).toBe('## Changes waiting to go live');
    expect(lines).toContain('2 changes waiting to go live (since 09:15)');
    expect(lines).toContain('- Urgent: 1 (#1)');
    expect(lines).toContain('- Routine: 1 (#2)');
  });

  it('is empty when nothing waits', () => {
    expect(pendingChangeLines({ changes: [], oldestAt: null })).toEqual([]);
  });
});
