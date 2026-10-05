import { describe, it, expect } from 'vitest';
import { buildPRTitle } from './prTitle.js';

describe('buildPRTitle', () => {
  it('formats a simple issue title with issue number and round', () => {
    const title = buildPRTitle('X', 185, 1);
    expect(title).toBe('X (#185, round 1)');
  });

  it('handles long issue titles by truncating to fit within max length', () => {
    const longTitle = 'a'.repeat(300);
    const maxLength = 256;
    const title = buildPRTitle(longTitle, 185, 1, maxLength);
    expect(title.length).toBeLessThanOrEqual(maxLength);
    expect(title).toMatch(/\(#185, round 1\)$/);
  });

  it('falls back to Genesis format when title is not available', () => {
    const title = buildPRTitle(undefined, 185, 1);
    expect(title).toBe('Genesis: work on #185 (round 1)');
  });

  it('falls back when title is an empty string', () => {
    const title = buildPRTitle('', 185, 1);
    expect(title).toBe('Genesis: work on #185 (round 1)');
  });

  it('handles different round numbers', () => {
    const title = buildPRTitle('Fix bug', 42, 3);
    expect(title).toBe('Fix bug (#42, round 3)');
  });

  it('handles edge case where suffix is longer than max length', () => {
    const title = buildPRTitle('X', 999999, 999, 10);
    expect(title).toBe('Genesis: work on #999999 (round 999)');
  });

  it('preserves full title when it fits exactly', () => {
    const title = buildPRTitle('Test', 1, 1, 256);
    expect(title).toBe('Test (#1, round 1)');
  });

  it('truncates title preserving suffix with various lengths', () => {
    const longTitle = 'Implementation of feature X: '.repeat(10);
    const title = buildPRTitle(longTitle, 100, 2, 100);
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title).toMatch(/\(#100, round 2\)$/);
    expect(title).toContain('Implementation');
  });
});
