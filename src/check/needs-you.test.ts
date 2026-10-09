import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNeedsYou } from './index.js';

const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const DAY = 86_400_000;
const line = (issue: number, reason: string, ago: number) =>
  JSON.stringify({ kind: 'run_progress', factory: 'f', issue, stage: 'needs_you', reason, timestamp: NOW - ago });
const dirWith = (lines: string[]): string => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-you-'));
  const day = new Date(NOW - 1000).toISOString().split('T')[0];
  writeFileSync(join(dir, `events.${day}.jsonl`), lines.join('\n') + '\n');
  return dir;
};

describe('checkNeedsYou', () => {
  it('lists the top 3 reasons by count', () => {
    const lines = [
      ...[1, 2, 3].map((i) => line(i, 'drift', 1000)),
      ...[4, 5].map((i) => line(i, 'limit-hit', 1000)),
      line(6, 'plan-rejected', 1000),
      line(7, 'check-failed-3x', 1000),
      line(8, 'other', 1000),
    ];
    const result = checkNeedsYou(dirWith(lines), NOW);
    expect(result.ok).toBe(true);
    expect(result.message).toBe('top reasons, last 7 days: drift 3, limit-hit 2, check-failed-3x 1');
  });

  it('ignores events older than 7 days', () => {
    expect(checkNeedsYou(dirWith([line(1, 'drift', 8 * DAY)]), NOW).message).toBe('none in the last 7 days');
  });

  it('says none for an empty log', () => {
    expect(checkNeedsYou(mkdtempSync(join(tmpdir(), 'needs-you-')), NOW).message).toBe('none in the last 7 days');
  });
});
