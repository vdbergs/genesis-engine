import { describe, expect, it } from 'vitest';
import { daylightAt, phaseAt } from './daylight';

const at = (h: number, m = 0): number => h * 60 + m;

describe('phaseAt', () => {
  it('is day from 08:00 to 17:30 and dusk from 17:30 to 20:00', () => {
    expect(phaseAt(at(8))).toBe('day');
    expect(phaseAt(at(12))).toBe('day');
    expect(phaseAt(at(17, 29))).toBe('day');
    expect(phaseAt(at(17, 30))).toBe('dusk');
    expect(phaseAt(at(19, 59))).toBe('dusk');
    expect(phaseAt(at(20))).toBe('night');
  });

  it('has dawn before the working day and wraps past midnight', () => {
    expect(phaseAt(at(6))).toBe('dawn');
    expect(phaseAt(at(2))).toBe('night');
    expect(phaseAt(at(12) + 1440)).toBe('day');
  });
});

describe('daylightAt', () => {
  it('is cooler and brighter by day than at dusk', () => {
    const day = daylightAt(at(12));
    const dusk = daylightAt(at(19));
    expect(day.warmth).toBeLessThan(dusk.warmth);
    expect(day.sun).toBeGreaterThan(dusk.sun);
    expect(day.sky).not.toBe(dusk.sky);
  });

  it('blends smoothly into dusk instead of jumping', () => {
    const before = daylightAt(at(17, 29));
    const after = daylightAt(at(17, 31));
    expect(Math.abs(after.warmth - before.warmth)).toBeLessThan(0.1);
  });
});
