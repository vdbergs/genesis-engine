import { describe, expect, it, vi } from 'vitest';
import { FixtureCeoChatApi, ServerCeoChatApi } from './ceo-chat-api';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ServerCeoChatApi', () => {
  it('posts the message to /api/ceo/chat and returns the reply', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { ok: true, reply: 'Hi.', proposals: ['Route chores'] }));
    const api = new ServerCeoChatApi({ baseUrl: 'http://127.0.0.1:9999/', fetch });
    await expect(api.send('Hello')).resolves.toEqual({ ok: true, reply: 'Hi.', proposals: ['Route chores'] });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9999/api/ceo/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Hello' }),
    });
  });

  it("returns the server's error, or the status when there is none", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(502, { ok: false, error: 'The CEO could not answer: proxy down' }))
      .mockResolvedValueOnce(new Response('nope', { status: 500 }));
    const api = new ServerCeoChatApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.send('a')).resolves.toEqual({ ok: false, error: 'The CEO could not answer: proxy down' });
    await expect(api.send('b')).resolves.toEqual({ ok: false, error: 'The CEO did not answer (HTTP 500)' });
  });

  it('reads the stored history', async () => {
    const messages = [{ role: 'user', content: 'Hi', timestamp: 1 }];
    const fetch = vi.fn().mockResolvedValue(json(200, { ok: true, messages }));
    const api = new ServerCeoChatApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.history()).resolves.toEqual(messages);
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9999/api/ceo/chat');
  });
});

describe('FixtureCeoChatApi', () => {
  it('answers without a server and remembers the conversation', async () => {
    const api = new FixtureCeoChatApi();
    const outcome = await api.send('Hello');
    expect(outcome.ok).toBe(true);
    expect((await api.history()).map((m) => m.role)).toEqual(['user', 'assistant']);
  });
});
