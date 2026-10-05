import { describe, expect, it } from 'vitest';
import { GE } from '../world/palette';
import { effectsFor, parseRenderOptions, presetFor, QualityMonitor } from './quality';

describe('palette tokens', () => {
  it('are 24-bit colours', () => {
    for (const [name, hex] of Object.entries(GE)) {
      expect(Number.isInteger(hex), name).toBe(true);
      expect(hex, name).toBeGreaterThanOrEqual(0);
      expect(hex, name).toBeLessThanOrEqual(0xffffff);
    }
  });

  it('match the style guide core tokens', () => {
    expect(GE.paper).toBe(0xf3e7cf);
    expect(GE.ink).toBe(0x3b2a20);
    expect(GE.inkSoft).toBe(0x6b5444);
  });

  it('are unique per token', () => {
    expect(new Set(Object.values(GE)).size).toBe(Object.keys(GE).length);
  });
});

describe('QualityMonitor', () => {
  it('drops to low after fps stays under 45 for 3 seconds', () => {
    const m = new QualityMonitor();
    expect(m.update(30, 0)).toBe('high');
    expect(m.update(30, 1500)).toBe('high');
    expect(m.update(30, 2999)).toBe('high');
    expect(m.update(30, 3000)).toBe('low');
  });

  it('resets when fps recovers', () => {
    const m = new QualityMonitor();
    m.update(30, 0);
    m.update(60, 2000);
    expect(m.update(30, 3000)).toBe('high');
    expect(m.update(30, 5999)).toBe('high');
    expect(m.update(30, 6000)).toBe('low');
  });

  it('treats exactly 45 fps as fine and ignores unmeasured readings', () => {
    const m = new QualityMonitor();
    m.update(0, 0);
    m.update(45, 100);
    expect(m.update(45, 10_000)).toBe('high');
    m.update(0, 20_000);
    expect(m.quality).toBe('high');
  });

  it('stays low once dropped', () => {
    const m = new QualityMonitor();
    m.update(10, 0);
    m.update(10, 3000);
    expect(m.update(60, 4000)).toBe('low');
  });
});

describe('effects and options', () => {
  it('low drops outlines and grain', () => {
    expect(effectsFor('high')).toEqual({ outlines: true, grain: true, grade: true });
    expect(effectsFor('low')).toEqual({ outlines: false, grain: false, grade: true });
  });

  it('toggles only turn effects off', () => {
    expect(effectsFor('high', { outlines: false, grain: true, grade: false })).toEqual({
      outlines: false,
      grain: true,
      grade: false,
    });
  });

  it('parses ?fx=off, ?quality and ?scene', () => {
    expect(parseRenderOptions('').fxEnabled).toBe(true);
    expect(parseRenderOptions('?fx=off').fxEnabled).toBe(false);
    expect(parseRenderOptions('?grain=off').toggles.grain).toBe(false);
    const low = parseRenderOptions('?quality=low');
    expect(low).toMatchObject({ quality: 'low', autoQuality: false });
    expect(parseRenderOptions('').autoQuality).toBe(true);
    expect(parseRenderOptions('?scene=test').testScene).toBe(true);
  });
});

describe('presetFor', () => {
  it('uses light settings on touch or small screens and caps the pixel ratio at 2', () => {
    expect(presetFor({ touch: true, width: 390, pixelRatio: 3 })).toEqual({
      quality: 'low',
      pixelRatio: 2,
      shadows: false,
    });
    expect(presetFor({ touch: false, width: 600, pixelRatio: 1 })).toMatchObject({
      quality: 'low',
    });
    expect(presetFor({ touch: true, width: 1180, pixelRatio: 2 })).toMatchObject({
      quality: 'low',
    });
  });

  it('keeps full quality on a desktop but still caps the pixel ratio', () => {
    expect(presetFor({ touch: false, width: 1440, pixelRatio: 3 })).toEqual({
      quality: 'high',
      pixelRatio: 2,
      shadows: true,
    });
  });
});
