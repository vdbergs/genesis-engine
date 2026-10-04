import { describe, expect, it } from 'vitest';
import { palette, getCSSVariables } from './palette';

describe('Palette tokens', () => {
  it('exposes all required color tokens as hex numbers', () => {
    // World and surface
    expect(palette.paper).toBe(0xf3e7cf);
    expect(palette.paperShadow).toBe(0xd9c7a3);
    expect(palette.ink).toBe(0x3b2a20);
    expect(palette.inkSoft).toBe(0x6b5444);
    expect(palette.terracotta).toBe(0xc4643f);
    expect(palette.ochre).toBe(0xdda94b);
    expect(palette.brass).toBe(0xb58a32);
    expect(palette.teal).toBe(0x3f7c80);
    expect(palette.slate).toBe(0x4e5d6c);
    expect(palette.moss).toBe(0x6f8f5a);
    expect(palette.skyDay).toBe(0xbfd9d6);
    expect(palette.skyDusk).toBe(0xe8a87c);
    expect(palette.skyNight).toBe(0x25324a);

    // Status
    expect(palette.gaugeGreen).toBe(0x4f9a4b);
    expect(palette.gaugeAmber).toBe(0xe0a21b);
    expect(palette.gaugeRed).toBe(0xc23b2e);
    expect(palette.needsYou).toBe(0xe0301e);
  });

  it('converts to CSS custom properties with correct hex format', () => {
    const css = getCSSVariables();
    expect(css['--ge-paper']).toBe('#f3e7cf');
    expect(css['--ge-ink']).toBe('#3b2a20');
    expect(css['--ge-terracotta']).toBe('#c4643f');
  });

  it('generates lowercase hex values matching style guide', () => {
    const css = getCSSVariables();
    // All values should be lowercase and 6 characters after #
    Object.values(css).forEach((value) => {
      expect(value).toMatch(/^#[0-9a-f]{6}$/);
    });
  });
});
