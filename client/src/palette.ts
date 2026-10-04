/**
 * Palette tokens from docs/visual/style-guide.md.
 * Used for materials, post-processing, and CSS custom properties.
 */

export const palette = {
  // World and surface tokens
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
  skyDay: 0xbfd9d6,
  skyDusk: 0xe8a87c,
  skyNight: 0x25324a,
  oil: 0x2b2622,
  scrap: 0xefe3c4,

  // Tier tokens
  tierBronze: 0xa8683a,
  tierSilver: 0xa9b1b8,
  tierGold: 0xd9a62e,

  // Status tokens
  gaugeGreen: 0x4f9a4b,
  gaugeAmber: 0xe0a21b,
  gaugeRed: 0xc23b2e,
  needsYou: 0xe0301e,
  needsYouGlow: 0xff8a73,
  dim: 0x8c8576,
  paused: 0x6c7fa3,
  tidy: 0x7fb5a6,
  focus: 0x1f5fbf,
} as const;

/**
 * CSS custom property names matching palette tokens.
 * Used to inject palette into CSS in index.html.
 */
export function getCSSVariables(): Record<string, string> {
  return {
    '--ge-paper': `#${palette.paper.toString(16).padStart(6, '0')}`,
    '--ge-paper-shadow': `#${palette.paperShadow.toString(16).padStart(6, '0')}`,
    '--ge-ink': `#${palette.ink.toString(16).padStart(6, '0')}`,
    '--ge-ink-soft': `#${palette.inkSoft.toString(16).padStart(6, '0')}`,
    '--ge-terracotta': `#${palette.terracotta.toString(16).padStart(6, '0')}`,
    '--ge-ochre': `#${palette.ochre.toString(16).padStart(6, '0')}`,
    '--ge-brass': `#${palette.brass.toString(16).padStart(6, '0')}`,
    '--ge-teal': `#${palette.teal.toString(16).padStart(6, '0')}`,
    '--ge-slate': `#${palette.slate.toString(16).padStart(6, '0')}`,
    '--ge-moss': `#${palette.moss.toString(16).padStart(6, '0')}`,
    '--ge-sky-day': `#${palette.skyDay.toString(16).padStart(6, '0')}`,
    '--ge-sky-dusk': `#${palette.skyDusk.toString(16).padStart(6, '0')}`,
    '--ge-sky-night': `#${palette.skyNight.toString(16).padStart(6, '0')}`,
    '--ge-oil': `#${palette.oil.toString(16).padStart(6, '0')}`,
    '--ge-scrap': `#${palette.scrap.toString(16).padStart(6, '0')}`,
    '--ge-tier-bronze': `#${palette.tierBronze.toString(16).padStart(6, '0')}`,
    '--ge-tier-silver': `#${palette.tierSilver.toString(16).padStart(6, '0')}`,
    '--ge-tier-gold': `#${palette.tierGold.toString(16).padStart(6, '0')}`,
    '--ge-gauge-green': `#${palette.gaugeGreen.toString(16).padStart(6, '0')}`,
    '--ge-gauge-amber': `#${palette.gaugeAmber.toString(16).padStart(6, '0')}`,
    '--ge-gauge-red': `#${palette.gaugeRed.toString(16).padStart(6, '0')}`,
    '--ge-needs-you': `#${palette.needsYou.toString(16).padStart(6, '0')}`,
    '--ge-needs-you-glow': `#${palette.needsYouGlow.toString(16).padStart(6, '0')}`,
    '--ge-dim': `#${palette.dim.toString(16).padStart(6, '0')}`,
    '--ge-paused': `#${palette.paused.toString(16).padStart(6, '0')}`,
    '--ge-tidy': `#${palette.tidy.toString(16).padStart(6, '0')}`,
    '--ge-focus': `#${palette.focus.toString(16).padStart(6, '0')}`,
  };
}
