import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_LINE_MS, FixtureStaffApi, ServerStaffApi } from './staff-api';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ServerStaffApi', () => {
  it('reads the staff view and a member, with and without the after cursor', async () => {
    const view = { working: [], recent: [] };
    const detail = { member: { id: 's-1' }, lines: [] };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(200, view))
      .mockResolvedValueOnce(json(200, detail))
      .mockResolvedValueOnce(json(200, detail))
      .mockResolvedValueOnce(json(200, detail));
    const api = new ServerStaffApi({ baseUrl: 'http://127.0.0.1:9999/', fetch });
    await expect(api.view()).resolves.toEqual(view);
    await expect(api.detail('s-1')).resolves.toEqual(detail);
    await api.detail('s-1', 42);
    await api.detail('s-1', 0);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      'http://127.0.0.1:9999/api/staff',
      'http://127.0.0.1:9999/api/staff/s-1',
      'http://127.0.0.1:9999/api/staff/s-1?after=42',
      'http://127.0.0.1:9999/api/staff/s-1?after=0',
    ]);
  });

  it('says when the server has no board, the member is unknown, or the server fails', async () => {
    const fetch = vi.fn().mockResolvedValue(json(404, { ok: false, error: 'unknown' }));
    const api = new ServerStaffApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.view()).rejects.toThrow('no local board');
    await expect(api.detail('s-9')).rejects.toThrow('s-9 is not on the staff board');
    fetch.mockResolvedValue(new Response('nope', { status: 500 }));
    await expect(api.view()).rejects.toThrow('HTTP 500');
    await expect(api.detail('s-9', 3)).rejects.toThrow('HTTP 500');
  });

  it('escapes the id in the URL', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { member: {}, lines: [] }));
    await new ServerStaffApi({ baseUrl: 'http://127.0.0.1:9999', fetch }).detail('a/b?c');
    expect(fetch.mock.calls[0]![0]).toBe('http://127.0.0.1:9999/api/staff/a%2Fb%3Fc');
  });
});

describe('FixtureStaffApi', () => {
  it('has every role at work, oldest first, and recent ones with outcomes, newest first', async () => {
    const api = new FixtureStaffApi(1_000_000, () => 1_000_000);
    const view = await api.view();
    expect(new Set(view.working.map((m) => m.role))).toEqual(new Set(['planner', 'plan_reviewer', 'worker', 'reviewer', 'critic', 'qa']));
    expect(view.working.filter((m) => m.role === 'worker')).toHaveLength(4);
    const starts = view.working.map((m) => m.startedAt);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(view.recent.length).toBeGreaterThan(0);
    expect(view.recent.every((m) => m.status !== 'working' && m.outcome && m.endedAt)).toBe(true);
    const ends = view.recent.map((m) => m.endedAt!);
    expect(ends).toEqual([...ends].sort((a, b) => b - a));
  });

  it('gives working members a new line every couple of seconds, read after the cursor', async () => {
    let clock = 1_000_000;
    const api = new FixtureStaffApi(clock, () => clock);
    const first = await api.detail('s-102');
    expect(first.lines.length).toBeGreaterThan(0);
    const cursor = first.lines[first.lines.length - 1]!.id;
    expect((await api.detail('s-102', cursor)).lines).toEqual([]);
    clock += FIXTURE_LINE_MS;
    const next = await api.detail('s-102', cursor);
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0]!.id).toBeGreaterThan(cursor);
    expect(next.member.lastLine).toBe(next.lines[0]!.text.replace(/\s+/g, ' ').trim());
    // Ended members stay quiet.
    const ended = await api.detail('s-99');
    clock += 5 * FIXTURE_LINE_MS;
    expect((await api.detail('s-99', ended.lines[ended.lines.length - 1]!.id)).lines).toEqual([]);
    await expect(api.detail('nobody')).rejects.toThrow('not on the staff board');
  });
});
