/**
 * Laya drift watch: in live triage, a share of Laya's decisions is also asked of the cloud model and saved
 * as a shadow row. When agreement over the last N sampled live decisions falls below the threshold, triage
 * goes back to shadow mode and one needs-you event says why. Sampled rows are marked `live-sample`, so the
 * window is seeded from earlier runs' samples and never counts shadow-mode rows.
 */

import type { LayaConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { CloudDecider, ShadowSink } from './shadow.js';
import { askCloud, saveShadowRow, shadowRow, type LayaReading } from './triage.js';

export interface DriftEntry {
  /** Order the pair was saved in. */
  seq: number;
  agreed: boolean;
}

/** Agreed share of the last `window` entries by `seq`; null when there are none. */
export function rollingAgreement(entries: DriftEntry[], window: number): number | null {
  const last = [...entries].sort((a, b) => a.seq - b.seq).slice(-window);
  if (last.length === 0) return null;
  return last.filter((entry) => entry.agreed).length / last.length;
}

export interface LayaDriftWatchOptions {
  cloud: CloudDecider;
  sink: ShadowSink;
  settings: LayaConfig;
  /** Share of live decisions sampled, 0 to 1. */
  rate: number;
  window: number;
  minAgreement: number;
  /** Switches triage back to shadow; a thrown error counts as a failed revert. */
  revert: () => { ok: true } | { ok: false; message: string } | Promise<{ ok: true } | { ok: false; message: string }>;
  notify: (summary: string) => Promise<void> | void;
  /** Called once when the watch trips, so the drop back to shadow is recorded as `spot_check_drift`. */
  onDrift?: () => void;
  /** Live samples saved by earlier runs, so the window carries over between processes. */
  seed?: DriftEntry[];
  /** Cloud calls running at once; a decision sampled while this many are running is skipped. */
  maxInFlight?: number;
  random?: () => number;
}

const DEFAULT_MAX_IN_FLIGHT = 8;

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

export class LayaDriftWatch {
  private readonly entries: DriftEntry[] = [];
  private readonly pending = new Set<Promise<void>>();
  private nextSeq = 0;
  private trippedFlag = false;

  constructor(private readonly options: LayaDriftWatchOptions) {
    const seed = [...(options.seed ?? [])].sort((a, b) => a.seq - b.seq).slice(-options.window);
    this.entries.push(...seed);
    this.nextSeq = seed.length > 0 ? seed[seed.length - 1]!.seq + 1 : 0;
  }

  /** True once agreement fell below the threshold; triage runs in shadow mode from then on. */
  get tripped(): boolean {
    return this.trippedFlag;
  }

  /** Live samples held in the window. */
  get samples(): number {
    return this.entries.length;
  }

  /** Maybe asks the cloud about Laya's live decision; never rejects. */
  sample(issue: GitHubIssue, laya: LayaReading, layaLatencyMs: number): void {
    if (this.trippedFlag) return;
    if (!((this.options.random ?? Math.random)() < this.options.rate)) return;
    if (this.pending.size >= (this.options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT)) return;
    const run = this.compare(issue, laya, layaLatencyMs).catch((error: unknown) => {
      console.warn(`Laya drift: sample failed (${error instanceof Error ? error.message : String(error)})`);
    });
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  /** Resolves once every sample started so far has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  private async compare(issue: GitHubIssue, laya: LayaReading, layaLatencyMs: number): Promise<void> {
    const cloud = await askCloud(this.options.cloud, `Ticket: ${issue.title}\n\n${issue.body}`);
    if (!cloud.answer || this.trippedFlag) return;
    const row = { ...shadowRow(issue, laya, layaLatencyMs, this.options.settings, cloud), source: 'live-sample' as const };
    saveShadowRow(this.options.sink, row);
    if (row.agreed === null) return;
    this.entries.push({ seq: this.nextSeq++, agreed: row.agreed });
    if (this.entries.length > this.options.window) this.entries.shift();
    await this.check();
  }

  private async check(): Promise<void> {
    if (this.trippedFlag || this.entries.length < this.options.window) return;
    const rate = rollingAgreement(this.entries, this.options.window);
    if (rate === null || rate >= this.options.minAgreement) return;
    // Set before any await, so concurrent samples cannot revert or notify twice.
    this.trippedFlag = true;
    try {
      this.options.onDrift?.();
    } catch (error) {
      console.warn(`Laya drift: could not record the drift (${error instanceof Error ? error.message : String(error)})`);
    }
    const measured = `agreement ${percent(rate)} over the last ${this.options.window} live samples is below the ${percent(this.options.minAgreement)} threshold`;
    let failure: string | undefined;
    try {
      const result = await this.options.revert();
      if (!result.ok) failure = result.message;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const summary =
      failure === undefined
        ? `Laya triage switched back to shadow: ${measured}`
        : `Laya triage drifted but the revert to shadow failed (${failure}): ${measured}. Set local.laya.triage_mode to shadow by hand.`;
    try {
      await this.options.notify(summary);
    } catch (error) {
      console.warn(`Laya drift: could not send the needs-you event (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}
