import { describe, expect, it, vi } from 'vitest';
import { assertNeedsYouReason, isNeedsYouReason, NEEDS_YOU_REASONS, topNeedsYouReasons, warnIfOtherReason } from './reasons.js';

describe('needs-you reasons', () => {
  it('accepts every listed code and rejects anything else', () => {
    for (const reason of NEEDS_YOU_REASONS) expect(() => assertNeedsYouReason(reason)).not.toThrow();
    for (const bad of [undefined, '', 'nope', 7]) {
      expect(isNeedsYouReason(bad)).toBe(false);
      expect(() => assertNeedsYouReason(bad)).toThrow(/reason code/);
    }
  });

  it('lists every code added for the former fallback sites', () => {
    for (const code of ['board-snapshot-failed', 'main-checkout-moved', 'restart-rolled-back', 'startup-failed', 'supervisor-crashed']) {
      expect(NEEDS_YOU_REASONS).toContain(code);
      expect(isNeedsYouReason(code)).toBe(true);
    }
  });

  it("warns with the caller's name on 'other' and stays quiet otherwise", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    warnIfOtherReason('foo', 'drift');
    expect(warn).not.toHaveBeenCalled();
    warnIfOtherReason('foo', 'other');
    expect(String(warn.mock.calls[0][0])).toContain('foo');
    warn.mockRestore();
  });

  it('sorts by count then name and keeps at most 3', () => {
    expect(topNeedsYouReasons({ a: 1, b: 5, c: 3, d: 3, e: 2, z: 0 })).toEqual([['b', 5], ['c', 3], ['d', 3]]);
  });
});
