import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectReviewRequest, REVIEW_REQUEST_DIR } from './index.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('collectReviewRequest', () => {
  let worktree: string;
  let dir: string;

  beforeEach(() => {
    worktree = mkdtempSync(join(tmpdir(), 'genesis-worker-review-'));
    dir = join(worktree, REVIEW_REQUEST_DIR);
    mkdirSync(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(worktree, { recursive: true, force: true });
  });

  it('reads the request and its files, then removes the folder', () => {
    writeFileSync(join(dir, 'request.json'), JSON.stringify({ title: ' Header ', question: 'Readable?', blocking: true }));
    writeFileSync(join(dir, 'shot.png'), PNG);
    writeFileSync(join(dir, 'notes.txt'), 'not allowed');
    expect(collectReviewRequest(worktree)).toEqual({
      title: 'Header',
      question: 'Readable?',
      blocking: true,
      files: [{ name: 'shot.png', data: PNG }],
    });
    expect(existsSync(dir)).toBe(false);
  });

  it('is not blocking unless it says so', () => {
    writeFileSync(join(dir, 'request.json'), JSON.stringify({ title: 'T', question: 'Q' }));
    expect(collectReviewRequest(worktree)?.blocking).toBe(false);
  });

  it('skips bad json and a missing title, and still removes the folder', () => {
    writeFileSync(join(dir, 'request.json'), '{nope');
    expect(collectReviewRequest(worktree)).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
    mkdirSync(dir);
    writeFileSync(join(dir, 'request.json'), JSON.stringify({ question: 'Q' }));
    expect(collectReviewRequest(worktree)).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  });

  it('is undefined without the folder', () => {
    rmSync(dir, { recursive: true });
    expect(collectReviewRequest(worktree)).toBeUndefined();
  });
});
