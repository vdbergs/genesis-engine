/**
 * What a factory's nameplate says and how it looks: pure mapping from world
 * state, kept apart from the canvas drawing so it can be unit-tested.
 */

import type { Factory, FactoryTier } from '@world/types';
import { GE } from './palette';

export interface NameplateLook {
  name: string;
  state: string;
  /** Colour of the state line. */
  stateColor: number;
  /** Colour of the factory name; dims when closed. */
  nameColor: number;
  /** Tier colour, for the roof trim. */
  tierColor: number;
  /** Plaque border; tier colour, or Needs-you red. */
  borderColor: number;
  /** True while the Needs-you halo should pulse. */
  pulse: boolean;
}

const TIER_COLOR: Record<FactoryTier, number> = {
  bronze: GE.tierBronze,
  silver: GE.tierSilver,
  gold: GE.tierGold,
};

export function nameplateLook(
  factory: Pick<Factory, 'name' | 'tier' | 'isOpen' | 'nameplate' | 'zones'>,
): NameplateLook {
  const base = {
    name: factory.name,
    nameColor: factory.isOpen ? GE.ink : GE.dim,
    tierColor: TIER_COLOR[factory.tier],
    borderColor: TIER_COLOR[factory.tier],
    pulse: false,
  };
  if (factory.nameplate === 'needs-you') {
    return {
      ...base,
      state: 'Needs you',
      stateColor: GE.needsYou,
      borderColor: GE.needsYou,
      pulse: true,
    };
  }
  if (factory.nameplate === 'paused-awaiting-CEO') {
    return { ...base, state: 'Paused · awaiting CEO', stateColor: GE.paused };
  }
  if (!factory.isOpen) return { ...base, state: 'Closed', stateColor: GE.dim };
  const busy = factory.zones.some((z) => z.agents.some((a) => a.activity !== 'idle'));
  return { ...base, state: busy ? 'Working' : 'Idle', stateColor: GE.inkSoft };
}

/** Needs-you pulse strength 0..1 at time `ms`: one smooth cycle per second (1 Hz). */
export function needsYouPulse(ms: number): number {
  return 0.5 - 0.5 * Math.cos((ms / 1000) * Math.PI * 2);
}

/** The five states the nameplate's status pill can show. */
export type PillState = 'running' | 'lunch-break' | 'needs-you' | 'stalled' | 'idle';

export const PILL_STATES: readonly PillState[] = ['running', 'lunch-break', 'needs-you', 'stalled', 'idle'];

/** Each pill state's label and style-guide colour (lunch break: paused blue; stalled: gauge amber). */
export const PILL: Record<PillState, { label: string; color: number }> = {
  running: { label: 'Running', color: GE.gaugeGreen },
  'lunch-break': { label: 'Lunch break', color: GE.paused },
  'needs-you': { label: 'Needs you', color: GE.needsYou },
  stalled: { label: 'Stalled', color: GE.gaugeAmber },
  idle: { label: 'Idle', color: GE.dim },
};

/** The pill state of a factory: needs-you first, then stalled (paused for the CEO), the lunch break, closed or idle, running. */
export function factoryPillState(
  factory: Pick<Factory, 'isOpen' | 'nameplate' | 'zones'>,
  lunch = false,
): PillState {
  if (factory.nameplate === 'needs-you') return 'needs-you';
  if (factory.nameplate === 'paused-awaiting-CEO') return 'stalled';
  if (!factory.isOpen) return 'idle';
  if (lunch) return 'lunch-break';
  return factory.zones.some((z) => z.agents.some((a) => a.activity !== 'idle')) ? 'running' : 'idle';
}

/** Key that changes whenever the plaque needs redrawing. */
export function lookKey(look: NameplateLook): string {
  return [look.name, look.state, look.stateColor, look.nameColor, look.borderColor].join('|');
}
