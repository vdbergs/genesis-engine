import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  StatusLineFileSource,
  parseUsageFile,
  unknownReading,
} from "./readings.js";

const NOW = new Date("2026-10-04T12:00:00Z").getTime();
const MAX_AGE_MS = 10 * 60 * 1000;

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

async function freshFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "usage-readings-"));
  dirs.push(dir);
  const path = join(dir, "usage.json");
  await writeFile(path, content, "utf8");
  return path;
}

function validPayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    weekly_used_percentage: 41.2,
    weekly_resets_at: Math.floor((NOW + 7 * 24 * 3600_000) / 1000),
    five_hour_used_percentage: 23.5,
    five_hour_resets_at: Math.floor((NOW + 3600_000) / 1000),
    written_at: new Date(NOW - 60_000).toISOString(),
    ...overrides,
  });
}

describe("parseUsageFile", () => {
  it("parses a valid file into 0..1 fractions with reset times", () => {
    const reading = parseUsageFile(validPayload(), NOW, MAX_AGE_MS);
    expect(reading.status).toBe("ok");
    expect(reading.reason).toBeUndefined();
    expect(reading.weekly).toBeCloseTo(0.412);
    expect(reading.fiveHour).toBeCloseTo(0.235);
    expect(reading.weeklyResetsAtMs).toBe(
      Math.floor((NOW + 7 * 24 * 3600_000) / 1000) * 1000,
    );
    expect(reading.fiveHourResetsAtMs).toBe(
      Math.floor((NOW + 3600_000) / 1000) * 1000,
    );
    expect(reading.updatedAtMs).toBe(NOW - 60_000);
  });

  it("accepts a genuine 0% without confusing it with unknown", () => {
    const reading = parseUsageFile(
      validPayload({ weekly_used_percentage: 0, five_hour_used_percentage: 0 }),
      NOW,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("ok");
    expect(reading.weekly).toBe(0);
    expect(reading.fiveHour).toBe(0);
  });

  it("accepts a file with only one window present", () => {
    const reading = parseUsageFile(
      JSON.stringify({
        five_hour_used_percentage: 80,
        five_hour_resets_at: Math.floor((NOW + 3600_000) / 1000),
        written_at: new Date(NOW - 1000).toISOString(),
      }),
      NOW,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("ok");
    expect(reading.fiveHour).toBe(0.8);
    expect(reading.weekly).toBeNull();
    expect(reading.weeklyResetsAtMs).toBeNull();
  });

  it("rejects out-of-range or non-numeric percentages per window", () => {
    const reading = parseUsageFile(
      validPayload({ weekly_used_percentage: 140, five_hour_used_percentage: "lots" }),
      NOW,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("no-windows");
    expect(reading.weekly).toBeNull();
    expect(reading.fiveHour).toBeNull();
  });

  it("boundary percentages 30/40/45/50/80 survive the round trip", () => {
    for (const pct of [30, 40, 45, 50, 80]) {
      const reading = parseUsageFile(
        validPayload({ weekly_used_percentage: pct }),
        NOW,
        MAX_AGE_MS,
      );
      expect(reading.weekly).toBeCloseTo(pct / 100);
    }
  });

  it("drops an expired 5-hour window but keeps a live weekly window", () => {
    const reading = parseUsageFile(
      validPayload({
        five_hour_used_percentage: 80,
        five_hour_resets_at: Math.floor((NOW - 60_000) / 1000),
      }),
      NOW,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("ok");
    expect(reading.fiveHour).toBeNull();
    expect(reading.fiveHourResetsAtMs).toBeNull();
    expect(reading.weekly).toBeCloseTo(0.412);
    expect(reading.weeklyResetsAtMs).not.toBeNull();
  });

  it("treats resets_at exactly equal to now as reset", () => {
    const resetsNowSec = Math.floor(NOW / 1000);
    const reading = parseUsageFile(
      JSON.stringify({
        five_hour_used_percentage: 80,
        five_hour_resets_at: resetsNowSec,
        written_at: new Date(NOW - 1000).toISOString(),
      }),
      resetsNowSec * 1000,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("no-windows");
    expect(reading.fiveHour).toBeNull();
    expect(reading.fiveHourResetsAtMs).toBeNull();
  });

  it("returns unknown/no-windows when both windows have passed", () => {
    const reading = parseUsageFile(
      validPayload({
        weekly_resets_at: Math.floor((NOW - 60_000) / 1000),
        five_hour_resets_at: Math.floor((NOW - 120_000) / 1000),
      }),
      NOW,
      MAX_AGE_MS,
    );
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("no-windows");
    expect(reading.weekly).toBeNull();
    expect(reading.fiveHour).toBeNull();
  });
});

describe("StatusLineFileSource", () => {
  it("reads a valid file", async () => {
    const path = await freshFile(validPayload());
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading.status).toBe("ok");
    expect(reading.weekly).toBeCloseTo(0.412);
    expect(reading.fiveHour).toBeCloseTo(0.235);
  });

  it("reports unknown (never 0%) for a missing file", async () => {
    const source = new StatusLineFileSource({
      filePath: join(tmpdir(), "genesis-test-does-not-exist", "usage.json"),
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading).toEqual(unknownReading("missing-file"));
    expect(reading.weekly).toBeNull();
    expect(reading.fiveHour).toBeNull();
  });

  it("reports unknown for a stale file older than the max age", async () => {
    const path = await freshFile(
      validPayload({ written_at: new Date(NOW - MAX_AGE_MS - 1000).toISOString() }),
    );
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("stale");
    // Stale percentages must not leak through as live readings.
    expect(reading.weekly).toBeNull();
    expect(reading.fiveHour).toBeNull();
  });

  it("reports unknown for malformed JSON", async () => {
    const path = await freshFile("{ not json,");
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("malformed-json");
    expect(reading.weekly).toBeNull();
  });

  it("reports unknown for a JSON array / non-object shape", async () => {
    const path = await freshFile("[1, 2, 3]");
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("invalid-shape");
  });

  it("reports unknown when the file has no usable windows", async () => {
    const path = await freshFile(
      JSON.stringify({ written_at: new Date(NOW).toISOString() }),
    );
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    const reading = await source.read();
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toBe("no-windows");
  });

  it("treats a file exactly at the max age as fresh", async () => {
    const path = await freshFile(
      validPayload({ written_at: new Date(NOW - MAX_AGE_MS).toISOString() }),
    );
    const source = new StatusLineFileSource({
      filePath: path,
      maxAgeMs: MAX_AGE_MS,
      clock: () => NOW,
    });
    expect((await source.read()).status).toBe("ok");
  });
});
