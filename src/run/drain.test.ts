import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearDrain, DRAIN_RESTART_EXIT_CODE, isDraining, requestDrain } from './drain.js';

describe('drain request', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-drain-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses 75 as the restart exit code', () => {
    expect(DRAIN_RESTART_EXIT_CODE).toBe(75);
  });

  it('is not draining without a request', () => {
    expect(isDraining(dir)).toBe(false);
  });

  it('requests, repeats and clears', () => {
    requestDrain(dir);
    requestDrain(dir);
    expect(isDraining(dir)).toBe(true);
    clearDrain(dir);
    expect(isDraining(dir)).toBe(false);
  });

  it('clearing with no request is fine (cancel)', () => {
    expect(() => clearDrain(dir)).not.toThrow();
  });

  it('creates the state dir when asked to drain', () => {
    const nested = join(dir, 'a', 'b');
    requestDrain(nested);
    expect(isDraining(nested)).toBe(true);
  });
});
