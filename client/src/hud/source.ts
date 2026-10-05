import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { WorldSnapshot } from '@world/types';
import type { WorldState, WorldStore } from '../data/store';

export type ConnectionState = 'fixture' | 'connecting' | 'reconnecting' | 'live' | 'offline';

/**
 * What the HUD reads. `storeSource` reads the live data store (the same one the
 * world uses); `fixtureSource` is a static demo adapter.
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

/** What the HUD shows before the first snapshot arrives: nothing used, no events. */
function emptySnapshot(state: WorldState): WorldSnapshot {
  return {
    schemaVersion: '1.0',
    generatedAt: state.generatedAt,
    hq: {
      usage: {
        weeklyFraction: 0,
        weeklyResetsAtMs: 0,
        fiveHourFraction: 0,
        fiveHourResetsAtMs: 0,
        currentLimit: 0,
        alertLevel: 'green',
        awaitingCEO: false,
        headroomTokensSavedToday: 0,
        raiseOptions: [],
      },
      proxyHealthy: state.proxyHealthy,
    },
    factories: [],
    events: [],
  };
}

/** Live adapter: the HUD reads the store the 3D world reads (server data, or a fixture played into it). */
export function storeSource(store: WorldStore): HudSource {
  let cached: { state: WorldState; snapshot: WorldSnapshot } | null = null;
  return {
    connection: () => {
      const { source, connection, ready } = store.getState();
      if (source === 'fixture') return 'fixture';
      if (connection === 'offline') return 'offline';
      if (connection === 'connected' && ready) return 'live';
      return connection === 'reconnecting' && ready ? 'reconnecting' : 'connecting';
    },
    snapshot: () => {
      const state = store.getState();
      if (cached?.state === state) return cached.snapshot;
      const snapshot: WorldSnapshot =
        state.ready && state.usage
          ? {
              schemaVersion: '1.0',
              generatedAt: state.generatedAt,
              hq: { usage: state.usage, proxyHealthy: state.proxyHealthy },
              factories: state.factories,
              events: state.events,
              issueTitles: state.issueTitles,
            }
          : emptySnapshot(state);
      cached = { state, snapshot };
      return snapshot;
    },
    subscribe: (listener) => store.subscribe(null, () => listener()),
  };
}
