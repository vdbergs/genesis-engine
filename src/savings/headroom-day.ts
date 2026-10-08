import type { SavingsReport, SavingsTotals } from './index.js';

/**
 * Today's Headroom savings, from Headroom's own totals.
 *
 * The per-call ledger (index.ts) reads Headroom's per-request response headers, but every
 * Claude call runs through the Agent SDK on the Claude Code login, which never exposes those
 * headers: on 2026-10-08 all 301 ledger records said 0 while Headroom had removed 1.3M tokens.
 * Headroom keeps cumulative totals in `GET /stats-history` (`lifetime`, plus a timestamped
 * `history` of the running totals), so today is the lifetime total minus the last point
 * before local midnight.
 */

/** One running-total point from `/stats-history`. */
interface HistoryPoint {
  timestamp?: unknown;
  total_tokens_saved?: unknown;
  total_input_tokens?: unknown;
}

export interface HeadroomDay {
  tokensSaved: number;
  /** Saved as a percent of what the calls would have sent: saved / (sent + saved) * 100. */
  percentSaved: number;
  /** Input tokens Headroom passed on today, after compression. */
  inputTokens: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function startOfLocalDay(nowMs: number): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Today's savings from a `/stats-history` body, or null when it has no usable totals.
 * Baseline: the last history point before local midnight; when every point is from today (the
 * proxy's history began today), the first point of today, so earlier days never leak in.
 */
export function headroomDaySavings(body: unknown, nowMs: number = Date.now()): HeadroomDay | null {
  const b = (body ?? {}) as { lifetime?: { tokens_saved?: unknown; total_input_tokens?: unknown }; history?: unknown };
  const savedNow = num(b.lifetime?.tokens_saved);
  const inputNow = num(b.lifetime?.total_input_tokens);
  if (savedNow === null || inputNow === null) return null;

  const midnight = startOfLocalDay(nowMs);
  const points = (Array.isArray(b.history) ? (b.history as HistoryPoint[]) : [])
    .map((p) => ({ at: Date.parse(String(p.timestamp)), saved: num(p.total_tokens_saved), input: num(p.total_input_tokens) }))
    .filter((p): p is { at: number; saved: number; input: number } => Number.isFinite(p.at) && p.saved !== null && p.input !== null)
    .sort((a, c) => a.at - c.at);
  const before = points.filter((p) => p.at < midnight);
  const baseline = before.length > 0 ? before[before.length - 1]! : points.find((p) => p.at >= midnight);
  if (!baseline) return null;

  const tokensSaved = Math.max(0, savedNow - baseline.saved);
  const inputTokens = Math.max(0, inputNow - baseline.input);
  const percentSaved = tokensSaved + inputTokens > 0 ? (tokensSaved / (tokensSaved + inputTokens)) * 100 : 0;
  return { tokensSaved, percentSaved, inputTokens };
}

/** Fetch `/stats-history` from the proxy and compute today; null when it cannot be read. */
export async function fetchHeadroomDay(
  proxyUrl: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<HeadroomDay | null> {
  try {
    const res = await fetchImpl(`${proxyUrl.replace(/\/+$/, '')}/stats-history`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return null;
    return headroomDaySavings(await res.json(), nowMs);
  } catch {
    return null;
  }
}

/**
 * The report with today's totals taken from Headroom. The per-call breakdown keeps only rows
 * that measured something (local models report headers; Claude calls never do), and `calls`
 * stays the number of calls Genesis made today (at least 1 when Headroom saved anything).
 */
export function withHeadroomDay(report: SavingsReport, today: HeadroomDay): SavingsReport & { source: 'headroom' } {
  const measured = (rows: Record<string, SavingsTotals>): Record<string, SavingsTotals> =>
    Object.fromEntries(Object.entries(rows).filter(([, r]) => r.tokensSaved > 0));
  return {
    ...report,
    day: {
      ...report.day,
      tokensBefore: today.inputTokens + today.tokensSaved,
      tokensAfter: today.inputTokens,
      tokensSaved: today.tokensSaved,
      percentSaved: today.percentSaved,
      calls: Math.max(report.day.calls, today.tokensSaved > 0 ? 1 : 0),
      byCaller: measured(report.day.byCaller),
      byModel: measured(report.day.byModel),
    },
    source: 'headroom',
  };
}
