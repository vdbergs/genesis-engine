/**
 * Style-guide colour tokens (docs/visual/style-guide.md §2) for the 3D scene.
 * Names match the `--ge-*` CSS custom properties without the prefix.
 */
export const GE = {
  paper: 0xf3e7cf,
  paperShadow: 0xd9c7a3,
  ink: 0x3b2a20,
  inkSoft: 0x6b5444,
  terracotta: 0xc4643f,
  ochre: 0xdda94b,
  brass: 0xb58a32,
  teal: 0x3f7c80,
  slate: 0x4e5d6c,
  moss: 0x6f8f5a,
  tierBronze: 0xa8683a,
  tierSilver: 0xa9b1b8,
  tierGold: 0xd9a62e,
  gaugeGreen: 0x4f9a4b,
  gaugeAmber: 0xe0a21b,
  gaugeRed: 0xc23b2e,
  needsYou: 0xe0301e,
  needsYouGlow: 0xff8a73,
  roundWarn: 0xf0b400,
  dim: 0x8c8576,
  paused: 0x6c7fa3,
  tidy: 0x6a8f9a,
} as const;

/** `0xrrggbb` as a CSS colour, for canvas-drawn labels. */
export function css(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}
