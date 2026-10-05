import { describe, it, expect } from 'vitest';
import { clutterCount } from './zones';

describe('clutterCount', () => {
  it('returns 0 for context fill below 30%', () => {
    expect(clutterCount(0)).toBe(0);
    expect(clutterCount(0.15)).toBe(0);
    expect(clutterCount(0.29)).toBe(0);
  });

  it('increases linearly from 30% to 70%', () => {
    const low = clutterCount(0.3);
    const mid = clutterCount(0.5);
    const high = clutterCount(0.7);
    expect(low).toBeGreaterThan(0);
    expect(mid).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(mid);
  });

  it('caps out at 70% context fill', () => {
    const at70 = clutterCount(0.7);
    const at80 = clutterCount(0.8);
    const at100 = clutterCount(1.0);
    expect(at80).toBe(at70);
    expect(at100).toBe(at70);
  });

  it('produces reasonable counts', () => {
    expect(clutterCount(0.3)).toBeGreaterThanOrEqual(5);
    expect(clutterCount(0.7)).toBeLessThanOrEqual(25);
  });
});
