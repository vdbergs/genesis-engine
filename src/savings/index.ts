/**
 * Headroom savings: one record per model call (tokens before and after compression, tied to the
 * caller), an append-only JSONL store, and aggregation by time window, caller and model.
 *
 * Stats come from Headroom's per-request response headers (`x-headroom-tokens-before` and
 * `x-headroom-tokens-after`, optionally `x-headroom-tokens-saved`). A call with no stats is still
 * recorded, as saved nothing, and recording never throws: measuring must not break a model call.
 */

import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LedgerSink } from './ledger.js';

export type SavingsLocation = 'cloud' | 'local';

/** One call's savings record. */
export interface SavingsRecord {
  /** Epoch ms. */
  timestamp: number;
  caller: string;
  model: string;
  tokensBefore: number;
  tokensAfter: number;
  tokensSaved: number;
  /** Output tokens, when the response reported them. */
  tokensOut?: number;
  /**
   * Set only when `compression.outputShaper.enabled` is on and Headroom reported its transforms:
   * true when its output shaper shaped this call, false when it did not. `tokensBefore` and
   * `tokensAfter` are Headroom's counts for the same call.
   */
  shaped?: boolean;
  location: SavingsLocation;
}

/** Headroom's per-request stats, as read from a response. */
export interface HeadroomStats {
  tokensBefore?: number;
  tokensAfter?: number;
  tokensOut?: number;
  /** Labels from `x-headroom-transforms`: what Headroom did to the request. */
  transforms?: string[];
}

/** What the recorder is told about one call. */
export interface SavingsCall {
  caller?: string;
  model: string;
  location: SavingsLocation;
  stats?: HeadroomStats;
  /** Whether Headroom's output shaper shaped this call; undefined when the shaper is off or Headroom did not say. */
  shaped?: boolean;
  /** Epoch ms; defaults to now. */
  timestamp?: number;
  /** Issue number the call worked on, when there is one. */
  ticket?: number;
}

/** Tokens saved and percent saved over some set of records. */
export interface SavingsTotals {
  /** Input tokens before compression (the sum of `tokensBefore`). */
  tokensIn: number;
  /** Input tokens after compression (the sum of `tokensAfter`), so `tokensIn - tokensOut = tokensSaved`. */
  tokensOut: number;
  tokensBefore: number;
  tokensAfter: number;
  tokensSaved: number;
  percentSaved: number;
  calls: number;
}

export interface SavingsAggregate extends SavingsTotals {
  byCaller: Record<string, SavingsTotals>;
  byModel: Record<string, SavingsTotals>;
}

export interface SavingsReport {
  /** Since this run (the server) started. */
  run: SavingsAggregate;
  hour: SavingsAggregate;
  day: SavingsAggregate;
  allTime: SavingsAggregate;
  /** True when Headroom has recorded nothing yet. */
  noData: boolean;
}

export const UNKNOWN_CALLER = 'unknown';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Headroom's comma-separated list of the transforms it applied to a request. */
export const HEADER_TRANSFORMS = 'x-headroom-transforms';

/**
 * Label Headroom adds to the transforms when its output shaper changed a request
 * (`output_shaper:verbosity:L<level>`, headroom-ai 0.39 `proxy/output_shaper.py`). The shaper
 * steers the request (a system-prompt tail and effort routing); it never rewrites a response, and
 * when it fails Headroom logs a warning and forwards the request unshaped.
 */
export const SHAPED_LABEL_PREFIX = 'output_shaper:verbosity:';

/** Whether the transforms show a shaped call; undefined when Headroom reported no transforms. */
export function shapedFromTransforms(transforms: readonly string[] | undefined): boolean | undefined {
  if (transforms === undefined) return undefined;
  return transforms.some((label) => label.startsWith(SHAPED_LABEL_PREFIX));
}

/** A non-negative finite number from a header value, or undefined. */
function headerNumber(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Read Headroom's stats from response headers (a `Headers`, or a plain object). Missing ones stay undefined. */
export function parseHeadroomHeaders(
  headers: { get(name: string): string | null } | Record<string, string | undefined> | undefined | null,
): HeadroomStats {
  if (!headers) return {};
  const get = (name: string): string | null | undefined => {
    if (typeof (headers as { get?: unknown }).get === 'function') {
      return (headers as { get(n: string): string | null }).get(name);
    }
    const lower = name.toLowerCase();
    const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
    return key === undefined ? undefined : (headers as Record<string, string | undefined>)[key];
  };
  const before = headerNumber(get('x-headroom-tokens-before'));
  let after = headerNumber(get('x-headroom-tokens-after'));
  if (after === undefined && before !== undefined) {
    const saved = headerNumber(get('x-headroom-tokens-saved'));
    if (saved !== undefined) after = Math.max(0, before - saved);
  }
  const out = headerNumber(get('x-headroom-tokens-output'));
  const transforms = get(HEADER_TRANSFORMS);
  const stats: HeadroomStats = {};
  if (before !== undefined) stats.tokensBefore = before;
  if (after !== undefined) stats.tokensAfter = after;
  if (out !== undefined) stats.tokensOut = out;
  if (typeof transforms === 'string') {
    stats.transforms = transforms.split(',').map((label) => label.trim()).filter((label) => label !== '');
  }
  return stats;
}

/** Build the record for a call. No stats means before = after = 0 and nothing saved. */
export function buildSavingsRecord(call: SavingsCall): SavingsRecord {
  const before = call.stats?.tokensBefore;
  const after = call.stats?.tokensAfter;
  const known = before !== undefined && after !== undefined;
  const record: SavingsRecord = {
    timestamp: call.timestamp ?? Date.now(),
    caller: call.caller?.trim() || UNKNOWN_CALLER,
    model: call.model,
    tokensBefore: known ? before : 0,
    tokensAfter: known ? after : 0,
    tokensSaved: known ? Math.max(0, before - after) : 0,
    location: call.location,
  };
  if (call.stats?.tokensOut !== undefined) record.tokensOut = call.stats.tokensOut;
  if (call.shaped !== undefined) record.shaped = call.shaped;
  return record;
}

function totalsOf(records: SavingsRecord[]): SavingsTotals {
  let tokensBefore = 0;
  let tokensAfter = 0;
  let tokensSaved = 0;
  for (const r of records) {
    tokensBefore += r.tokensBefore;
    tokensAfter += r.tokensAfter;
    tokensSaved += r.tokensSaved;
  }
  const percentSaved = tokensBefore > 0 ? Math.round((tokensSaved / tokensBefore) * 1000) / 10 : 0;
  return {
    tokensIn: tokensBefore,
    tokensOut: tokensAfter,
    tokensBefore,
    tokensAfter,
    tokensSaved,
    percentSaved,
    calls: records.length,
  };
}

function groupTotals(records: SavingsRecord[], key: (r: SavingsRecord) => string): Record<string, SavingsTotals> {
  const groups = new Map<string, SavingsRecord[]>();
  for (const r of records) {
    const k = key(r);
    const list = groups.get(k);
    if (list) list.push(r);
    else groups.set(k, [r]);
  }
  return Object.fromEntries([...groups].map(([k, list]) => [k, totalsOf(list)]));
}

/**
 * Totals for records in a window (`sinceMs` and `untilMs` both inclusive, both optional), with
 * the same figures grouped by caller and by model.
 */
export function aggregateSavings(
  records: SavingsRecord[],
  window: { sinceMs?: number; untilMs?: number } = {},
): SavingsAggregate {
  const inWindow = records.filter(
    (r) =>
      (window.sinceMs === undefined || r.timestamp >= window.sinceMs) &&
      (window.untilMs === undefined || r.timestamp <= window.untilMs),
  );
  return {
    ...totalsOf(inWindow),
    byCaller: groupTotals(inWindow, (r) => r.caller),
    byModel: groupTotals(inWindow, (r) => r.model),
  };
}

/**
 * Aggregates for this run (since `runStartedAtMs`; all time when not given), the last hour, the
 * last day and all time, as of `nowMs`.
 */
export function savingsReport(
  records: SavingsRecord[],
  nowMs: number = Date.now(),
  runStartedAtMs?: number,
): SavingsReport {
  return {
    run: aggregateSavings(records, { sinceMs: runStartedAtMs, untilMs: nowMs }),
    hour: aggregateSavings(records, { sinceMs: nowMs - HOUR_MS, untilMs: nowMs }),
    day: aggregateSavings(records, { sinceMs: nowMs - DAY_MS, untilMs: nowMs }),
    allTime: aggregateSavings(records),
    noData: records.length === 0,
  };
}

export interface SavingsStoreOptions {
  /** State directory; records go to `<stateDir>/headroom-savings.jsonl`. */
  stateDir: string;
  filename?: string;
  logger?: { warn: (message: string) => void };
}

/**
 * Append-only JSONL store of savings records. The factory keeps its state as files under the
 * state directory (it has no database layer), so the records live there too.
 */
export class SavingsStore {
  private readonly filePath: string;
  private readonly logger: { warn: (message: string) => void };
  private cache: SavingsRecord[] = [];
  /** Bytes of the file already parsed into the cache. */
  private offset = 0;

  constructor(options: SavingsStoreOptions) {
    this.filePath = join(options.stateDir, options.filename ?? 'headroom-savings.jsonl');
    this.logger = options.logger ?? console;
  }

  /** Append a record. Never throws; a failed write is logged and the record is lost. */
  append(record: SavingsRecord): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      this.logger.warn(`Could not store Headroom savings record: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Every stored record; a missing file is empty and a malformed line is skipped with a warning.
   * Parsed records are cached and only bytes appended since the last read are parsed, so a read
   * costs little however large the file has grown.
   */
  readAll(): SavingsRecord[] {
    let size: number;
    try {
      size = statSync(this.filePath).size;
    } catch {
      this.cache = [];
      this.offset = 0;
      return [];
    }
    if (size < this.offset) {
      // The file shrank (truncated or replaced): start over.
      this.cache = [];
      this.offset = 0;
    }
    if (size > this.offset) {
      const buffer = Buffer.alloc(size - this.offset);
      let read = 0;
      try {
        const fd = openSync(this.filePath, 'r');
        try {
          read = readSync(fd, buffer, 0, buffer.length, this.offset);
        } finally {
          closeSync(fd);
        }
      } catch {
        return this.cache;
      }
      const text = buffer.subarray(0, read);
      // Only complete lines are consumed; a partial last line waits for the rest of its write.
      const end = text.lastIndexOf(0x0a) + 1;
      for (const line of text.subarray(0, end).toString('utf8').split('\n')) {
        if (line.trim() === '') continue;
        const record = parseRecord(line);
        if (record) this.cache.push(record);
        else this.logger.warn('Skipping malformed Headroom savings line');
      }
      this.offset += end;
    }
    return this.cache;
  }
}

/** A stored line as a record, or undefined when any required field is missing or the wrong type. */
function parseRecord(line: string): SavingsRecord | undefined {
  let r: Partial<SavingsRecord> | null;
  try {
    r = JSON.parse(line) as Partial<SavingsRecord> | null;
  } catch {
    return undefined;
  }
  if (!r || typeof r !== 'object') return undefined;
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (
    !count(r.timestamp) ||
    !count(r.tokensBefore) ||
    !count(r.tokensAfter) ||
    !count(r.tokensSaved) ||
    typeof r.caller !== 'string' ||
    r.caller === '' ||
    typeof r.model !== 'string' ||
    r.model === '' ||
    (r.location !== 'cloud' && r.location !== 'local')
  ) {
    return undefined;
  }
  return r as SavingsRecord;
}

/**
 * Records savings for each call into a store and, for cloud calls Headroom reported counts for,
 * a row in the ledger.
 */
export class SavingsRecorder {
  constructor(
    private readonly store: Pick<SavingsStore, 'append'>,
    private readonly ledger?: LedgerSink,
    private readonly logger: { warn: (message: string) => void } = console,
  ) {}

  /** Record one call and return the record; never throws, with or without Headroom stats. */
  record(call: SavingsCall): SavingsRecord {
    const record = buildSavingsRecord(call);
    try {
      this.store.append(record);
    } catch {
      // Measuring must never break a model call.
    }
    const known = call.stats?.tokensBefore !== undefined && call.stats.tokensAfter !== undefined;
    if (this.ledger && call.location === 'cloud' && known) {
      try {
        this.ledger.insert({
          model: record.model,
          ticket: call.ticket ?? null,
          stage: record.caller,
          tokensBefore: record.tokensBefore,
          tokensAfter: record.tokensAfter,
          saved: record.tokensSaved,
          createdAt: new Date(record.timestamp).toISOString(),
        });
      } catch (error) {
        this.logger.warn(`Could not write Headroom ledger row: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return record;
  }
}
