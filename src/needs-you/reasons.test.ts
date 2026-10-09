import { describe, expect, it } from 'vitest';
import { assertNeedsYouReason, isNeedsYouReason, NEEDS_YOU_REASONS, topNeedsYouReasons } from './reasons.js';

describe('needs-you reasons', () => {
  it('accepts every listed code and rejects anything else', () => {
    for (const reason of NEEDS_YOU_REASONS) expect(() => assertNeedsYouReason(reason)).not.toThrow();
    for (const bad of [undefined, '', 'nope', 7]) {
      expect(isNeedsYouReason(bad)).toBe(false);
      expect(() => assertNeedsYouReason(bad)).toThrow(/reason code/);
    }
  });

  it('sorts by count then name and keeps at most 3', () => {
    expect(topNeedsYouReasons({ a: 1, b: 5, c: 3, d: 3, e: 2, z: 0 })).toEqual([['b', 5], ['c', 3], ['d', 3]]);
  });
});
