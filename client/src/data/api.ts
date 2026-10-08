import type { WorldCommand, CommandResult } from '@world/commands';
import type { TownLayout } from '@world/town-layout';
import type { WorldEvent, WorldSnapshot } from '@world/types';

export const DEFAULT_SERVER = 'http://127.0.0.1:8790';

/** The slice of the WebSocket API the client uses (so tests can fake it). */
export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface EventHandlers {
  onOpen?: () => void;
  onEvent: (event: WorldEvent) => void;
  onClose: () => void;
}

/** Everything the data layer needs from a backend: the real server or the fixture one. */
export interface WorldApi {
  getSnapshot(): Promise<WorldSnapshot>;
  sendCommand(command: WorldCommand): Promise<CommandResult>;
  /** Returns a function that closes the connection without firing `onClose`. */
  connectEvents(handlers: EventHandlers): () => void;
}

export interface ApiOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  socket?: SocketFactory;
}

/** Accepts a bare WorldEvent or an `{ event }` envelope; anything else is ignored. */
export function parseEventMessage(data: unknown): WorldEvent | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(data);
    const candidate = (parsed as { event?: unknown } | null)?.event ?? parsed;
    if (candidate && typeof (candidate as { kind?: unknown }).kind === 'string')
      return candidate as WorldEvent;
  } catch {
    // Malformed frame: drop it, the next snapshot resyncs anyway.
  }
  return null;
}

/** Typed client for `genesis serve`: GET /api/snapshot, POST /api/commands, WebSocket /api/events. */
export class ServerApi implements WorldApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly socketFactory: SocketFactory;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.socketFactory = options.socket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
  }

  async getSnapshot(): Promise<WorldSnapshot> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/snapshot`);
    if (!res.ok) throw new Error(`snapshot failed: HTTP ${res.status}`);
    return (await res.json()) as WorldSnapshot;
  }

  /** Resolves with the server's typed result; rejects only if the server cannot be reached. */
  async sendCommand(command: WorldCommand): Promise<CommandResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(command),
    });
    if (res.status >= 500) throw new Error(`command failed: HTTP ${res.status}`);
    return (await res.json()) as CommandResult;
  }

  /** GET /api/town-layout, sending the client's sticky factory slots so the server lays out the same town. */
  async fetchTownLayout(previous: ReadonlyMap<string, number>): Promise<TownLayout> {
    const prev = encodeURIComponent(JSON.stringify(Object.fromEntries(previous)));
    const res = await this.fetchImpl(`${this.baseUrl}/api/town-layout?prev=${prev}`);
    if (!res.ok) throw new Error(`town layout failed: HTTP ${res.status}`);
    return (await res.json()) as TownLayout;
  }

  connectEvents(handlers: EventHandlers): () => void {
    const socket = this.socketFactory(this.baseUrl.replace(/^http/, 'ws') + '/api/events');
    let closed = false;
    socket.onopen = () => handlers.onOpen?.();
    socket.onmessage = (msg) => {
      const event = parseEventMessage(msg.data);
      if (event) handlers.onEvent(event);
    };
    const lost = () => {
      if (closed) return;
      closed = true;
      handlers.onClose();
    };
    socket.onclose = lost;
    socket.onerror = lost;
    return () => {
      closed = true;
      socket.close();
    };
  }
}
