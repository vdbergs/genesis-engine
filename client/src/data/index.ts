import type { WorldCommand, CommandResult } from '@world/commands';
import { DEFAULT_SERVER, ServerApi, type WorldApi } from './api';
import { Connection } from './connection';
import { FixturePlayer, isFixtureName, type FixtureName } from './fixture';
import { WorldStore } from './store';

export * from './store';
export * from './api';
export * from './connection';
export * from './fixture';

export interface WorldData {
  store: WorldStore;
  /** Send a control action to the server; state changes only when its events come back. */
  sendCommand(command: WorldCommand): Promise<CommandResult>;
  stop(): void;
}

/** Only loopback servers are allowed, so a crafted link cannot point the client elsewhere. */
export function resolveServer(param: string | null): string {
  if (!param) return DEFAULT_SERVER;
  try {
    const url = new URL(param);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
      return url.origin;
  } catch {
    // fall through to the default
  }
  return DEFAULT_SERVER;
}

/**
 * Start the data layer from the page's query string. `?fixture=quiet|busy|limit`
 * plays a fixture with no server; otherwise connect to `?server=` (default
 * http://127.0.0.1:8790) and fall back to the `busy` fixture if nothing answers.
 */
export function startWorldData(search: string, api?: WorldApi): WorldData {
  const params = new URLSearchParams(search);
  const store = new WorldStore();
  const fixtureParam = params.get('fixture');

  const playFixture = (name: FixtureName): WorldData => {
    const player = new FixturePlayer(name, store);
    player.start();
    return { store, sendCommand: (c) => player.sendCommand(c), stop: () => player.stop() };
  };

  if (isFixtureName(fixtureParam)) return playFixture(fixtureParam);

  const server = api ?? new ServerApi({ baseUrl: resolveServer(params.get('server')) });
  let fallback: FixturePlayer | null = null;
  const connection = new Connection(server, store, {
    onInitialFailure: () => {
      fallback = new FixturePlayer('busy', store);
      fallback.start();
    },
  });
  connection.start();
  return {
    store,
    sendCommand: (c) => (fallback ? fallback.sendCommand(c) : server.sendCommand(c)),
    stop: () => {
      connection.stop();
      fallback?.stop();
    },
  };
}
