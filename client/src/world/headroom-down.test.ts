import { describe, expect, it } from 'vitest';
import { downtimeMs, formatDowntime } from './headroom-down';

describe('downtimeMs', () => {
  it('is the injected clock minus the outage start', () => {
    let now = 10_000;
    expect(downtimeMs(4_000, () => now)).toBe(6_000);
    now = 70_000;
    expect(downtimeMs(4_000, () => now)).toBe(66_000);
  });

  it('is 0 when Headroom is up or the clock is behind the start', () => {
    expect(downtimeMs(null, () => 10_000)).toBe(0);
    expect(downtimeMs(20_000, () => 10_000)).toBe(0);
  });
});

describe('formatDowntime', () => {
  it('shows seconds, minutes or hours', () => {
    expect(formatDowntime(42_000)).toBe('42s');
    expect(formatDowntime(185_000)).toBe('3m 05s');
    expect(formatDowntime(3_720_000)).toBe('1h 02m');
  });
});
