import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGitRunner, createGitResult } from '../git/worktrees.js';
import { PENDING_BASELINE_FILE, formatClock, type PendingChange, type PendingState } from '../pending/index.js';
import { checkBoardPending, checkPending } from './pending.js';

const HOUR = 3_600_000;
const NOW = new Date(2026, 9, 10, 12, 0).getTime();

const change = (urgency: PendingChange['urgency'], ageMs: number): PendingChange => ({
  sha: 'a'.repeat(40),
  ticket: 1,
  urgency,
  at: NOW - ageMs,
});

const stateOf = (changes: PendingChange[]): PendingState => ({
  changes,
  oldestAt: changes.length ? Math.min(...changes.map((c) => c.at)) : null,
});

describe('checkPending', () => {
  it('shows a count of 0 and no warning when nothing waits', () => {
    const result = checkPending(stateOf([]), 6, NOW);
    expect(result.message).toMatch(/^0 waiting/);
    expect(result.warn).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it('splits 2 routine and 1 urgent change', () => {
    const result = checkPending(stateOf([change('routine', HOUR), change('urgent', HOUR), change('routine', HOUR)]), 6, NOW);
    expect(result.message).toContain('3 waiting (1 urgent, 2 routine)');
    expect(result.warn).toBeUndefined();
  });

  it('warns, without failing, when the oldest change has waited past the limit', () => {
    const over = checkPending(stateOf([change('routine', 7 * HOUR)]), 6, NOW);
    expect(over.warn).toBe(true);
    expect(over.ok).toBe(true);
    expect(checkPending(stateOf([change('routine', 5 * HOUR)]), 6, NOW).warn).toBeUndefined();
  });
});

describe('checkBoardPending', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pending-check-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const logLine = (sha: string, at: number, subject: string): string => `\x01${sha}\t${at / 1000}\t${subject}\n\nsrc/a.ts\n`;

  it('says there is no baseline when the server has not saved one', async () => {
    const result = await checkBoardPending(dir, '.', 6, NOW);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('no baseline yet');
  });

  it('reports the age and clock time of the earliest change, however git orders them', async () => {
    writeFileSync(join(dir, PENDING_BASELINE_FILE), JSON.stringify({ sha: 'abc123' }));
    const earliest = NOW - 5 * HOUR;
    const git = new FakeGitRunner([
      createGitResult({
        stdout:
          logLine('b'.repeat(40), NOW - HOUR, 'Second (#2)') +
          logLine('c'.repeat(40), earliest, 'First (#3)') +
          logLine('d'.repeat(40), NOW - 2 * HOUR, 'Third (#4)'),
      }),
    ]);
    const result = await checkBoardPending(dir, '.', 6, NOW, git.runner);
    expect(result.message).toContain('3 waiting (0 urgent, 3 routine)');
    expect(result.message).toContain('oldest 5h 0m');
    expect(result.message).toContain(`(since ${formatClock(earliest)})`);
    expect(git.calls[0]?.args.slice(0, 2)).toEqual(['log', 'abc123..main']);
  });
});
