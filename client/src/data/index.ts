import type { WorldCommand, CommandResult } from '@world/commands';
import type { TownLayout } from '@world/town-layout';
import { DEFAULT_SERVER, ServerApi, type WorldApi } from './api';
import { ServerConfigApi, FixtureConfigApi, type ConfigApi } from './config-api';
import { Connection } from './connection';
import { FixtureReferencesApi, ServerReferencesApi, type ReferencesApi } from './references-api';
import { FixtureCeoChatApi, ServerCeoChatApi, type CeoChatApi } from './ceo-chat-api';
import { FixtureBoardApi, ServerBoardApi, type BoardApi } from './board-api';
import { FixtureReviewApi, ServerReviewApi, type ReviewApi } from './review-api';
import { FixtureStaffApi, ServerStaffApi, type StaffApi } from './staff-api';
import { FixturePlayer, isFixtureName, type FixtureName } from './fixture';
import { WorldStore } from './store';
import type { SceneCommand } from '../town/commands';
import { TourPlayer, parseSpeed } from '../tour/player';
import { TourBoardApi } from '../tour/board';
import { createTownSource, resolveSource, type TownFeed } from '../town/source';

export * from './store';
export * from './api';
export * from './connection';
export * from './fixture';
export * from './config-api';
export * from './config-diff';
export * from './references-api';
export * from './ceo-chat-api';
export * from './board-api';
export * from './staff-api';
export * from './review-api';

export interface WorldData {
  store: WorldStore;
  /** Send a control action to the server; state changes only when its events come back. */
  sendCommand(command: WorldCommand): Promise<CommandResult>;
  /** The config endpoint the manager's console edits (a fake one in fixture mode). */
  config: ConfigApi;
  /** The reference board the References panel shows (kept in memory in fixture mode). */
  references: ReferencesApi;
  /** The CEO chat (a stand-in that explains itself in fixture mode). */
  ceoChat: CeoChatApi;
  /** The local board's tickets and flights (kept in memory in fixture mode). */
  board: BoardApi;
  /** Visuals sent to the owner for review (kept in memory in fixture mode). */
  reviews: ReviewApi;
  /** Every agent at work and its live terminal (a made-up crew in fixture mode). */
  staff: StaffApi;
  // GET /api/headroom/savings; rejects on any error (and always in fixture mode: no data).
  savings(): Promise<unknown>;
  /** Town feed chosen by `?source=live|replay`; absent when the page did not ask for one. */
  town?: TownFeed;
  /** Calls `listener` with the scene commands the town feed produces; returns an unsubscribe function. */
  onSceneCommands(listener: (commands: SceneCommand[]) => void): () => void;
  // GET /api/town-layout for the given sticky slots; rejects in fixture mode (the client lays the town out itself).
  townLayout(previous: ReadonlyMap<string, number>): Promise<TownLayout>;
  /** The sign-off tour's player, present only with `?tour`; the page drives it from its frame loop. */
  tour?: TourPlayer;
  stop(): void;
}

/** The page's localStorage, or null where it is blocked (private modes, tests). */
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Only loopback servers are allowed, so a crafted link cannot point the client elsewhere.
 * Without `?server=`, a page served by `genesis serve` talks to its own origin, so it also
 * works through the LAN gateway (phone, laptop); the Vite dev server uses DEFAULT_SERVER.
 */
export function resolveServer(param: string | null, pageOrigin: string | null = null): string {
  if (!param) return pageOrigin ?? DEFAULT_SERVER;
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
 * plays a fixture with no server; `?tour` (with `&speed=`) plays the sign-off tour the same
 * way, with pause, step and restart; otherwise connect to `?server=` (default
 * http://127.0.0.1:8790) and fall back to the `busy` fixture if nothing answers.
 */
export function startWorldData(search: string, api?: WorldApi): WorldData {
  const params = new URLSearchParams(search);
  const store = new WorldStore();
  const fixtureParam = params.get('fixture');

  const fixtureConfig = new FixtureConfigApi(browserStorage());
  const fixtureReferences = new FixtureReferencesApi();
  const fixtureChat = new FixtureCeoChatApi();
  const fixtureBoard = new FixtureBoardApi();
  const sceneListeners = new Set<(commands: SceneCommand[]) => void>();
  const onSceneCommands: WorldData['onSceneCommands'] = (l) => {
    sceneListeners.add(l);
    return () => sceneListeners.delete(l);
  };
  const fixtureStaff = new FixtureStaffApi();
  const fixtureReviews = new FixtureReviewApi();
  const playFixture = (name: FixtureName): WorldData => {
    const player = new FixturePlayer(name, store);
    player.start();
    return {
      store,
      sendCommand: (c) => player.sendCommand(c),
      config: fixtureConfig,
      references: fixtureReferences,
      ceoChat: fixtureChat,
      board: fixtureBoard,
      staff: fixtureStaff,
      reviews: fixtureReviews,
      savings: () => Promise.reject(new Error('no savings data in fixture mode')),
      onSceneCommands,
      townLayout: () => Promise.reject(new Error('no town layout endpoint in fixture mode')),
      stop: () => player.stop(),
    };
  };

  if (isFixtureName(fixtureParam)) return playFixture(fixtureParam);

  // `?tour` plays the sign-off tour on the fixture world; no server api, connection or town source is built.
  if (params.has('tour')) {
    const tour = new TourPlayer(store, parseSpeed(params.get('speed')));
    return {
      store,
      tour,
      sendCommand: () => Promise.reject(new Error('no commands during the tour')),
      config: fixtureConfig,
      references: fixtureReferences,
      ceoChat: fixtureChat,
      board: new TourBoardApi(store),
      staff: fixtureStaff,
      reviews: fixtureReviews,
      savings: () => Promise.reject(new Error('no savings data in fixture mode')),
      onSceneCommands,
      townLayout: () => Promise.reject(new Error('no town layout endpoint in fixture mode')),
      stop: () => undefined,
    };
  }

  const pageOrigin =
    import.meta.env.DEV || typeof location === 'undefined' || !location.origin.startsWith('http')
      ? null
      : location.origin;
  const baseUrl = resolveServer(params.get('server'), pageOrigin);
  const server = api ?? new ServerApi({ baseUrl });
  const serverConfig = new ServerConfigApi({ baseUrl });
  const serverReferences = new ServerReferencesApi({ baseUrl });
  const serverChat = new ServerCeoChatApi({ baseUrl });
  const serverBoard = new ServerBoardApi({ baseUrl });
  const layoutApi = new ServerApi({ baseUrl });
  const serverStaff = new ServerStaffApi({ baseUrl });
  const serverReviews = new ServerReviewApi({ baseUrl });
  let fallback: FixturePlayer | null = null;
  const connection = new Connection(server, store, {
    onInitialFailure: () => {
      fallback = new FixturePlayer('busy', store);
      fallback.start();
    },
  });
  connection.start();
  const source = resolveSource(search, import.meta.env.VITE_TOWN_SOURCE);
  const town = source
    ? createTownSource(source, {
        api: server,
        board: serverBoard,
        emit: (commands) => sceneListeners.forEach((l) => l(commands)),
        recorded: [],
      })
    : undefined;
  town?.start();
  return {
    store,
    town,
    onSceneCommands,
    sendCommand: (c) => (fallback ? fallback.sendCommand(c) : server.sendCommand(c)),
    config: {
      getConfig: () => (fallback ? fixtureConfig : serverConfig).getConfig(),
      saveConfig: (r) => (fallback ? fixtureConfig : serverConfig).saveConfig(r),
    },
    ceoChat: {
      history: () => (fallback ? fixtureChat : serverChat).history(),
      send: (m) => (fallback ? fixtureChat : serverChat).send(m),
    },
    board: {
      board: () => (fallback ? fixtureBoard : serverBoard).board(),
      ticket: (n) => (fallback ? fixtureBoard : serverBoard).ticket(n),
      add: (r) => (fallback ? fixtureBoard : serverBoard).add(r),
      move: (n, to) => (fallback ? fixtureBoard : serverBoard).move(n, to),
      archive: (q) => (fallback ? fixtureBoard : serverBoard).archive(q),
    },
    staff: {
      view: () => (fallback ? fixtureStaff : serverStaff).view(),
      detail: (id, after) => (fallback ? fixtureStaff : serverStaff).detail(id, after),
    },
    reviews: {
      list: () => (fallback ? fixtureReviews : serverReviews).list(),
      archive: (p) => (fallback ? fixtureReviews : serverReviews).archive(p),
      get: (id) => (fallback ? fixtureReviews : serverReviews).get(id),
      fileUrl: (id, name) => (fallback ? fixtureReviews : serverReviews).fileUrl(id, name),
      answer: (id, d, n) => (fallback ? fixtureReviews : serverReviews).answer(id, d, n),
    },
    references: {
      list: () => (fallback ? fixtureReferences : serverReferences).list(),
      add: (r) => (fallback ? fixtureReferences : serverReferences).add(r),
      imageUrl: (ref) => (fallback ? fixtureReferences : serverReferences).imageUrl(ref),
    },
    savings: async () => {
      const res = await fetch(`${baseUrl}/api/headroom/savings`);
      if (!res.ok) throw new Error(`savings ${res.status}`);
      return res.json();
    },
    townLayout: (previous) =>
      fallback ? Promise.reject(new Error('no town layout endpoint in fixture mode')) : layoutApi.fetchTownLayout(previous),
    stop: () => {
      connection.stop();
      town?.stop();
      fallback?.stop();
    },
  };
}
