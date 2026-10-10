/**
 * Time-of-day lighting for the painterly town: pure keyframes, kept apart from
 * the scene so they can be unit-tested. Daylight over working hours, dusk in
 * the evening, and the style guide's other two keyframes (dawn, night) around them.
 */

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';

export interface Daylight {
  phase: DayPhase;
  /** How strongly the rooms' warm work light shows: 0 in full daylight, 1 at night. */
  warmth: number;
  /** Sky tint as 0xrrggbb. */
  sky: number;
  /** Strength of the sun, 0..1. */
  sun: number;
}

const DAY_START = 8 * 60;
const DUSK_START = 17 * 60 + 30;
const DUSK_END = 20 * 60;
const DAWN_START = 5 * 60;

interface Key {
  warmth: number;
  sky: number;
  sun: number;
}

const KEYS: Record<DayPhase, Key> = {
  dawn: { warmth: 0.6, sky: 0xe9c9a0, sun: 0.5 },
  day: { warmth: 0.15, sky: 0xcfe0d8, sun: 1 },
  dusk: { warmth: 0.85, sky: 0x8d93ad, sun: 0.35 },
  night: { warmth: 1, sky: 0x2f3a4f, sun: 0.1 },
};

/** The phase at `minutes` since midnight: day 08:00 to 17:30, dusk 17:30 to 20:00. */
export function phaseAt(minutes: number): DayPhase {
  const m = ((minutes % 1440) + 1440) % 1440;
  if (m >= DAY_START && m < DUSK_START) return 'day';
  if (m >= DUSK_START && m < DUSK_END) return 'dusk';
  if (m >= DAWN_START && m < DAY_START) return 'dawn';
  return 'night';
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function mix(a: number, b: number, t: number): number {
  const r = lerp((a >> 16) & 255, (b >> 16) & 255, t);
  const g = lerp((a >> 8) & 255, (b >> 8) & 255, t);
  const bl = lerp(a & 255, b & 255, t);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
}

/** The lighting at `minutes` since midnight; the phase's own keyframe, blended in over its first half hour. */
export function daylightAt(minutes: number): Daylight {
  const m = ((minutes % 1440) + 1440) % 1440;
  const phase = phaseAt(m);
  const key = KEYS[phase];
  const start = { dawn: DAWN_START, day: DAY_START, dusk: DUSK_START, night: DUSK_END }[phase];
  const previous: Record<DayPhase, DayPhase> = { dawn: 'night', day: 'dawn', dusk: 'day', night: 'dusk' };
  const since = (m - start + 1440) % 1440;
  const t = Math.min(since / 30, 1);
  const from = KEYS[previous[phase]];
  return {
    phase,
    warmth: lerp(from.warmth, key.warmth, t),
    sky: mix(from.sky, key.sky, t),
    sun: lerp(from.sun, key.sun, t),
  };
}

/** Minutes since local midnight for a clock reading in ms. */
export function minutesOf(ms: number): number {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}
