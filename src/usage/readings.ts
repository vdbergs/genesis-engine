import { readFile } from "node:fs/promises";

/**
 * Live usage-meter input for the usage-limits engine.
 *
 * Fractions are 0..1 (`0.41` = 41% consumed). Any field is `null` when it is
 * not known. `null` never means zero: an unknown meter must not read as an
 * empty meter, or the factory would burn past its limits blind.
 */
export interface UsageReading {
  /** Weekly (seven-day) window consumed, 0..1, or null when unknown. */
  weekly: number | null;
  /** 5-hour window consumed, 0..1, or null when unknown. */
  fiveHour: number | null;
  /** Epoch ms when the weekly window resets, or null when unknown. */
  weeklyResetsAtMs: number | null;
  /** Epoch ms when the 5-hour window resets, or null when unknown. */
  fiveHourResetsAtMs: number | null;
  /** Epoch ms the underlying file was written, or null when unknown. */
  updatedAtMs: number | null;
  /**
   * `'ok'` when the backing data is fresh and at least one window is known;
   * `'unknown'` otherwise. Consumers must treat `'unknown'` as
   * "no new information", never as "usage is zero".
   */
  status: "ok" | "unknown";
  /** Machine-readable reason for `status: "unknown"` (for logging). */
  reason?:
    | "missing-file"
    | "unreadable"
    | "malformed-json"
    | "invalid-shape"
    | "stale"
    | "no-windows";
}

/** Source of live usage readings. Implementations must never throw. */
export interface UsageReadingsSource {
  read(): Promise<UsageReading>;
}

/** A reading with every field unknown. */
export function unknownReading(
  reason: UsageReading["reason"],
): UsageReading {
  return {
    weekly: null,
    fiveHour: null,
    weeklyResetsAtMs: null,
    fiveHourResetsAtMs: null,
    updatedAtMs: null,
    status: "unknown",
    reason,
  };
}

/**
 * On-disk format written by tools/usage-statusline/write-usage-file.mjs.
 * Percentages are 0..100 (Claude Code status-line units); resets are Unix
 * epoch seconds (Claude Code status-line units).
 */
export interface UsageFilePayload {
  weekly_used_percentage?: unknown;
  weekly_resets_at?: unknown;
  five_hour_used_percentage?: unknown;
  five_hour_resets_at?: unknown;
  /** ISO-8601 string or epoch ms number. */
  written_at?: unknown;
}

/** Default freshness horizon: interactive status lines refresh per reply. */
export const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;

function toFraction(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return value / 100;
}

function toResetsAtMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return Math.floor(value * 1000);
}

function toWrittenAtMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Accept epoch ms; also tolerate epoch seconds (10 digits vs 13).
    return value < 1e12 ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/**
 * Pure parser: file content + clock -> reading. Exported for testing;
 * `StatusLineFileSource` adds the filesystem layer on top.
 */
export function parseUsageFile(
  content: string,
  nowMs: number,
  maxAgeMs: number,
): UsageReading {
  let payload: UsageFilePayload;
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return unknownReading("invalid-shape");
    }
    payload = parsed as UsageFilePayload;
  } catch {
    return unknownReading("malformed-json");
  }

  let weekly: number | null = toFraction(payload.weekly_used_percentage);
  let fiveHour: number | null = toFraction(payload.five_hour_used_percentage);
  let weeklyResetsAtMs: number | null = toResetsAtMs(payload.weekly_resets_at);
  let fiveHourResetsAtMs: number | null = toResetsAtMs(
    payload.five_hour_resets_at,
  );
  // A window whose reset has passed is dropped (mirrors Claude Code
  // status-line docs): treat it as absent, not live.
  if (weeklyResetsAtMs !== null && weeklyResetsAtMs <= nowMs) {
    weekly = null;
    weeklyResetsAtMs = null;
  }
  if (fiveHourResetsAtMs !== null && fiveHourResetsAtMs <= nowMs) {
    fiveHour = null;
    fiveHourResetsAtMs = null;
  }
  if (weekly === null && fiveHour === null) {
    return unknownReading("no-windows");
  }

  const updatedAtMs = toWrittenAtMs(payload.written_at);
  if (updatedAtMs === null || nowMs - updatedAtMs > maxAgeMs) {
    return unknownReading("stale");
  }

  return {
    weekly,
    fiveHour,
    weeklyResetsAtMs,
    fiveHourResetsAtMs,
    updatedAtMs,
    status: "ok",
  };
}

export interface StatusLineFileSourceOptions {
  /** Absolute path of the JSON file the status-line script writes. */
  filePath: string;
  /** Max age of the file before readings go `unknown`. Defaults to 10 min. */
  maxAgeMs?: number;
  /** Clock override (tests). Defaults to `Date.now`. */
  clock?: () => number;
}

/**
 * Reads usage percentages from the JSON file a Claude Code status-line
 * script writes (see tools/usage-statusline/). Tolerant by contract:
 * a missing, unreadable, malformed, or stale file yields an `unknown`
 * reading — never 0%, never a throw.
 */
export class StatusLineFileSource implements UsageReadingsSource {
  private readonly filePath: string;
  private readonly maxAgeMs: number;
  private readonly clock: () => number;

  constructor(options: StatusLineFileSourceOptions) {
    this.filePath = options.filePath;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.clock = options.clock ?? Date.now;
  }

  async read(): Promise<UsageReading> {
    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      return unknownReading(code === "ENOENT" ? "missing-file" : "unreadable");
    }
    return parseUsageFile(content, this.clock(), this.maxAgeMs);
  }
}
