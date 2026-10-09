import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DESIGN_REQUEST_DIR, collectDesignRequest } from './request.js';

const dirs: string[] = [];
function worktreeWith(request?: unknown, raw?: string): string {
  const root = mkdtempSync(path.join(tmpdir(), 'genesis-design-'));
  dirs.push(root);
  if (request !== undefined || raw !== undefined) {
    mkdirSync(path.join(root, DESIGN_REQUEST_DIR, 'out'), { recursive: true });
    writeFileSync(path.join(root, DESIGN_REQUEST_DIR, 'out', 'old.svg'), '<svg/>');
    writeFileSync(path.join(root, DESIGN_REQUEST_DIR, 'request.json'), raw ?? JSON.stringify(request));
  }
  return root;
}

describe('collectDesignRequest', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reads a request, removes request.json and keeps a delivered design', () => {
    const root = worktreeWith({ title: ' Login ', need: 'A mock-up', why: 'To confirm', askOwner: true });
    expect(collectDesignRequest(root)).toEqual({ title: 'Login', need: 'A mock-up', why: 'To confirm', askOwner: true });
    expect(existsSync(path.join(root, DESIGN_REQUEST_DIR, 'request.json'))).toBe(false);
    expect(existsSync(path.join(root, DESIGN_REQUEST_DIR, 'out', 'old.svg'))).toBe(true);
  });

  it('defaults askOwner to false and why to empty', () => {
    expect(collectDesignRequest(worktreeWith({ title: 'T', need: 'N' }))).toEqual({ title: 'T', need: 'N', why: '', askOwner: false });
  });

  it('ignores a request without a title or need, or with bad json', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(collectDesignRequest(worktreeWith({ need: 'N' }))).toBeUndefined();
    expect(collectDesignRequest(worktreeWith({ title: 'T' }))).toBeUndefined();
    expect(collectDesignRequest(worktreeWith(undefined, 'not json'))).toBeUndefined();
  });

  it('returns undefined when there is no request', () => {
    expect(collectDesignRequest(worktreeWith())).toBeUndefined();
  });
});
