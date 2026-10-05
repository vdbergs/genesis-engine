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
  /** Icon cap for the status pill, so the state never rests on colour alone. */
  icon?: 'broom';
}

/** True if any zone is being compacted or has a cleaning crew in it. */
function zoneTidying(factory: Pick<Factory, 'zones'>): boolean {
  return factory.zones.some((z) =>
    z.agents.some((a) => a.activity === 'compacting' || a.role === 'cleaning-crew'),
  );
}

const TIER_COLOR: Record<FactoryTier, number> = {
  bronze: GE.tierBronze,
  silver: GE.tierSilver,
  gold: GE.tierGold,
};

export function nameplateLook(
  factory: Pick<Factory, 'name' | 'tier' | 'isOpen' | 'nameplate' | 'zones'>,
  /** True while a cleaning crew is on site, including the sweep after an issue ends. */
  crewOnSite = false,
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
  if (crewOnSite || zoneTidying(factory)) {
    return { ...base, state: 'Tidying up', stateColor: GE.tidy, icon: 'broom' };
  }
  const busy = factory.zones.some((z) => z.agents.some((a) => a.activity !== 'idle'));
  return { ...base, state: busy ? 'Working' : 'Idle', stateColor: GE.inkSoft };
}

/** Needs-you pulse strength 0..1 at time `ms`: one smooth cycle per second (1 Hz). */
export function needsYouPulse(ms: number): number {
  return 0.5 - 0.5 * Math.cos((ms / 1000) * Math.PI * 2);
}

/** Key that changes whenever the plaque needs redrawing. */
export function lookKey(look: NameplateLook): string {
  return [look.name, look.state, look.stateColor, look.nameColor, look.borderColor, look.icon ?? ''].join('|');
}
