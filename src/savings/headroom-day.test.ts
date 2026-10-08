import { describe, expect, it } from 'vitest';
import { fetchHeadroomDay, headroomDaySavings, withHeadroomDay } from './headroom-day.js';
import { savingsReport } from './index.js';

const local = (y: number, mo: number, d: number, h: number, mi = 0): number => new Date(y, mo - 1, d, h, mi).getTime();
const point = (at: number, saved: number, input: number) => ({ timestamp: new Date(at).toISOString(), total_tokens_saved: saved, total_input_tokens: input });

describe('headroomDaySavings', () => {
  it("is today's growth of Headroom's lifetime totals since the last point before midnight", () => {
    const now = local(2026, 10, 8, 20, 30);
    const body = {
      lifetime: { tokens_saved: 46_000_000, total_input_tokens: 700_000_000 },
      history: [
        point(local(2026, 10, 7, 9), 44_000_000, 610_000_000),
        point(local(2026, 10, 7, 23, 50), 44_700_000, 618_000_000),
        point(local(2026, 10, 8, 10), 45_000_000, 640_000_000),
      ],
    };
    const day = headroomDaySavings(body, now)!;
    expect(day.tokensSaved).toBe(1_300_000);
    expect(day.inputTokens).toBe(82_000_000);
    expect(day.percentSaved).toBeCloseTo((1_300_000 / 83_300_000) * 100, 6);
  });

  it('uses the first point of today when the history began today', () => {
    const now = local(2026, 10, 8, 20);
    const body = { lifetime: { tokens_saved: 500, total_input_tokens: 10_000 }, history: [point(local(2026, 10, 8, 9), 100, 2_000)] };
    expect(headroomDaySavings(body, now)).toMatchObject({ tokensSaved: 400, inputTokens: 8_000 });
  });

  it('returns null without usable totals', () => {
    expect(headroomDaySavings({}, Date.now())).toBeNull();
    expect(headroomDaySavings({ lifetime: { tokens_saved: 1, total_input_tokens: 1 }, history: [] }, Date.now())).toBeNull();
  });

  it('fetches /stats-history and gives null when the proxy cannot be read', async () => {
    const now = local(2026, 10, 8, 12);
    const body = { lifetime: { tokens_saved: 300, total_input_tokens: 9_700 }, history: [point(local(2026, 10, 7, 12), 100, 4_000)] };
    const urls: string[] = [];
    const ok = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    expect(await fetchHeadroomDay('http://127.0.0.1:8787/', ok, now)).toMatchObject({ tokensSaved: 200 });
    expect(urls).toEqual(['http://127.0.0.1:8787/stats-history']);
    const down = (async () => {
      throw new Error('refused');
    }) as unknown as typeof fetch;
    expect(await fetchHeadroomDay('http://127.0.0.1:8787', down, now)).toBeNull();
  });
});

describe('withHeadroomDay', () => {
  it("puts Headroom's day on the report and keeps only measured per-call rows", () => {
    const now = Date.now();
    const report = savingsReport(
      [
        { timestamp: now, caller: 'reviewer', model: 'sonnet', tokensBefore: 0, tokensAfter: 0, tokensSaved: 0, location: 'cloud' },
        { timestamp: now, caller: 'chores', model: 'qwen', tokensBefore: 100, tokensAfter: 60, tokensSaved: 40, location: 'local' },
      ],
      now,
    );
    const merged = withHeadroomDay(report, { tokensSaved: 1_000, percentSaved: 2.5, inputTokens: 39_000 });
    expect(merged.source).toBe('headroom');
    expect(merged.day).toMatchObject({ tokensSaved: 1_000, percentSaved: 2.5, calls: 2 });
    expect(Object.keys(merged.day.byCaller)).toEqual(['chores']);
    expect(Object.keys(merged.day.byModel)).toEqual(['qwen']);
  });
});
