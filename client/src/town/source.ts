import type { WorldEvent } from '@world/types';
import { eventToCommands, type SceneCommand } from './commands';
import { LiveTownSubscriber, type LiveTownDeps } from './live';

export type TownSource = 'live' | 'replay';

/** Reads `?source=live|replay`; null when absent or unknown. */
export function parseSource(search: string): TownSource | null {
  const value = new URLSearchParams(search).get('source');
  return value === 'live' || value === 'replay' ? value : null;
}

/** `?source=` wins, then the build-time default (`VITE_TOWN_SOURCE`), else no town feed. */
export function resolveSource(search: string, configDefault?: string | null): TownSource | null {
  const fromUrl = parseSource(search);
  if (fromUrl) return fromUrl;
  return configDefault === 'live' || configDefault === 'replay' ? configDefault : null;
}

/** Plays recorded events through the same mapper the live subscriber uses. */
export class ReplayTownReader {
  readonly kind = 'replay' as const;
  readonly disconnected = false;

  constructor(
    private readonly events: readonly WorldEvent[],
    private readonly emit: (commands: SceneCommand[]) => void,
  ) {}

  onChange(): () => void {
    return () => undefined;
  }

  start(): void {
    for (const e of this.events) this.emit(eventToCommands(e));
  }

  stop(): void {}
}

export type TownFeed = LiveTownSubscriber | ReplayTownReader;

export interface TownSourceDeps extends LiveTownDeps {
  recorded: readonly WorldEvent[];
}

/** The live subscriber or the replay reader, as configured. */
export function createTownSource(source: TownSource, deps: TownSourceDeps): TownFeed {
  return source === 'live' ? new LiveTownSubscriber(deps) : new ReplayTownReader(deps.recorded, deps.emit);
}
