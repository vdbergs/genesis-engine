import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { WorldSnapshot } from '@world/types';

export type ConnectionState = 'fixture' | 'connecting' | 'live' | 'offline';

/**
 * What the HUD reads. The data-layer store will implement this; until it
 * lands, `fixtureSource` is the only implementation.
 */
export interface HudSource {
  connection(): ConnectionState;
  snapshot(): WorldSnapshot;
  /** Calls `listener` after any change; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

const FIXTURES: Record<string, WorldSnapshot> = {
  quiet: quietSnapshot,
  busy: busySnapshot,
  limit: limitReachedSnapshot,
};

/** Fixture adapter; pick one with `?fixture=quiet|busy|limit` (default busy). */
export function fixtureSource(name: string | null): HudSource {
  const snapshot = FIXTURES[name ?? ''] ?? busySnapshot;
  return {
    connection: () => 'fixture',
    snapshot: () => snapshot,
    subscribe: () => () => {},
  };
}
