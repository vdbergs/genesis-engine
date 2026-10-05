import { DEFAULT_SERVER, type ApiOptions } from './api';

/** One message in the CEO chat, as `/api/ceo/chat` stores it. */
export interface CeoChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Epoch ms. */
  timestamp: number;
}

/** The CEO's answer: its reply and the titles of any proposals it filed. */
export type CeoChatOutcome = { ok: true; reply: string; proposals: string[] } | { ok: false; error: string };

/** What the chat panel needs from a backend: the real server or the fixture. */
export interface CeoChatApi {
  /** The stored conversation, oldest first. */
  history(): Promise<CeoChatMessage[]>;
  /** Resolves with the answer or the server's error; rejects only if the server cannot be reached. */
  send(message: string): Promise<CeoChatOutcome>;
}

/** Typed client for `/api/ceo/chat` on `genesis serve`. */
export class ServerCeoChatApi implements CeoChatApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async history(): Promise<CeoChatMessage[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/ceo/chat`);
    if (!res.ok) throw new Error(`chat history failed: HTTP ${res.status}`);
    const body = (await res.json()) as { messages?: CeoChatMessage[] };
    return Array.isArray(body.messages) ? body.messages : [];
  }

  async send(message: string): Promise<CeoChatOutcome> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/ceo/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; reply?: unknown; proposals?: unknown; error?: unknown }
      | null;
    if (!res.ok || !body?.ok || typeof body.reply !== 'string') {
      const error = typeof body?.error === 'string' ? body.error : `The CEO did not answer (HTTP ${res.status})`;
      return { ok: false, error };
    }
    const proposals = Array.isArray(body.proposals) ? body.proposals.filter((p): p is string => typeof p === 'string') : [];
    return { ok: true, reply: body.reply, proposals };
  }
}

/** Fixture mode: no server, so the CEO says where to find it instead of answering. */
export class FixtureCeoChatApi implements CeoChatApi {
  private readonly messages: CeoChatMessage[] = [];

  history(): Promise<CeoChatMessage[]> {
    return Promise.resolve([...this.messages]);
  }

  send(message: string): Promise<CeoChatOutcome> {
    const reply = 'This is a fixture, so there is no CEO to ask. Run `genesis serve` and open the page it serves to talk to the CEO.';
    const now = Date.now();
    this.messages.push({ role: 'user', content: message, timestamp: now }, { role: 'assistant', content: reply, timestamp: now });
    return Promise.resolve({ ok: true, reply, proposals: [] });
  }
}
