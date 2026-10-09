import { describe, expect, it, vi } from 'vitest';
import { FixtureReviewApi, ServerReviewApi } from './review-api';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ServerReviewApi', () => {
  it('reads the open list, the archive page and one request', async () => {
    const request = { id: 4, title: 'T', files: ['a.png'] };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(200, { open: [request], count: 1 }))
      .mockResolvedValueOnce(json(200, { items: [request], total: 1 }))
      .mockResolvedValueOnce(json(200, request));
    const api = new ServerReviewApi({ baseUrl: 'http://127.0.0.1:9999/', fetch });
    await expect(api.list()).resolves.toEqual([request]);
    await expect(api.archive({ offset: 20, limit: 10 })).resolves.toEqual({ items: [request], total: 1 });
    await expect(api.get(4)).resolves.toEqual(request);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      'http://127.0.0.1:9999/api/reviews',
      'http://127.0.0.1:9999/api/reviews/archive?offset=20&limit=10',
      'http://127.0.0.1:9999/api/reviews/4',
    ]);
  });

  it('builds file urls and says when the inbox is missing', async () => {
    const fetch = vi.fn().mockResolvedValue(json(404, { ok: false }));
    const api = new ServerReviewApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    expect(api.fileUrl(4, 'my shot.png')).toBe('http://127.0.0.1:9999/api/reviews/4/files/my%20shot.png');
    await expect(api.list()).rejects.toThrow('no review inbox');
    await expect(api.get(9)).rejects.toThrow('gone');
  });

  it('posts the decision and note, and returns the request or the error', async () => {
    const request = { id: 4, status: 'approved' };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(200, { ok: true, request }))
      .mockResolvedValueOnce(json(409, { ok: false, error: 'this request is already approved' }));
    const api = new ServerReviewApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.answer(4, 'changes', 'Darker')).resolves.toEqual({ ok: true, request });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9999/api/reviews/4', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'changes', note: 'Darker' }),
    });
    await expect(api.answer(4, 'approve')).resolves.toEqual({ ok: false, error: 'this request is already approved' });
  });
});

describe('FixtureReviewApi', () => {
  it('answering moves a request from the open list to the archive', async () => {
    const api = new FixtureReviewApi(1_000_000);
    const open = await api.list();
    expect(open.map((r) => r.id)).toEqual([3, 2, 1]);
    await expect(api.answer(3, 'changes')).resolves.toMatchObject({ ok: false });
    await expect(api.answer(3, 'approve')).resolves.toMatchObject({ ok: true });
    expect((await api.list()).map((r) => r.id)).toEqual([2, 1]);
    expect((await api.archive()).items.map((r) => r.id)).toEqual([3]);
    await expect(api.answer(3, 'approve')).resolves.toMatchObject({ ok: false });
  });
});
