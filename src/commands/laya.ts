/** `genesis laya report`: agreement between Laya and the cloud shadow, per decision kind, from the saved rows. */

import { existsSync } from 'node:fs';
import { loadConfig, saveConfigPatch } from '../config/index.js';
import { checkLiveGate, DEFAULT_LIVE_MIN_AGREEMENT, DEFAULT_LIVE_MIN_SAMPLES, gateRows } from '../dispatcher/live-gate.js';
import { MODE_KEYS } from '../dispatcher/spot-check.js';
import { ShadowStore, type ShadowKind, type ShadowRow } from '../dispatcher/shadow.js';

const KINDS: ShadowKind[] = ['triage', 'routing', 'pass_fail'];
const KIND_LABELS: Record<ShadowKind, string> = { triage: 'Triage', routing: 'Routing', pass_fail: 'Pass/fail' };
const MAX_DISAGREEMENTS = 10;

export interface LayaReportOptions {
  last?: number;
  since?: string;
  json?: boolean;
}

export interface ModelAgreement {
  samples: number;
  agreed: number;
  rate: number | null;
}

export interface KindAgreement {
  /** The same counts split by the Laya model that answered; rows saved before models were recorded are `unknown`. */
  models: Record<string, ModelAgreement>;
  samples: number;
  agreed: number;
  rate: number | null;
}

export interface Disagreement {
  ticketId: number;
  kind: ShadowKind;
  laya: string;
  cloud: string;
  at: string;
}

export interface LayaReport {
  schemaVersion: 1;
  total: number;
  kinds: Record<ShadowKind, KindAgreement>;
  disagreements: Disagreement[];
  medianLatencyMs: { laya: number | null; cloud: number | null };
}

/** Reads `--last N`, `--since <date>` and `--json`; undefined when an argument is unknown or a value is missing. */
export function parseLayaReportArgs(args: string[]): LayaReportOptions | undefined {
  const options: LayaReportOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--last') {
      const last = Number(args[++i]);
      if (!Number.isInteger(last) || last < 1) return undefined;
      options.last = last;
    } else if (arg === '--since') {
      const since = args[++i];
      if (!since) return undefined;
      options.since = since;
    } else {
      return undefined;
    }
  }
  return options;
}

function kindOf(row: ShadowRow): ShadowKind {
  return row.kind ?? 'triage';
}

function describeDecision(kind: ShadowKind, size: string | null, risky: boolean | null): string {
  if (size === null) return 'missing';
  if (kind !== 'triage') return size;
  if (risky === null) return 'missing';
  return `${size}, ${risky ? 'risky' : 'not risky'}`;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function formatMedian(value: number | null): string {
  return value === null ? 'n/a' : `${Math.round(value)} ms`;
}

function savedAt(row: ShadowRow): string {
  return row.createdAt ?? '';
}

/** Rows in the order they were saved are kept as the tie-break for equal timestamps. */
export function selectRows(rows: ShadowRow[], options: Pick<LayaReportOptions, 'last' | 'since'>): ShadowRow[] {
  let selected = rows.map((row, index) => ({ row, index }));
  if (options.since !== undefined) {
    const since = new Date(options.since).getTime();
    selected = selected.filter(({ row }) => new Date(savedAt(row)).getTime() >= since);
  }
  if (options.last !== undefined) {
    selected = selected
      .sort((a, b) => savedAt(b.row).localeCompare(savedAt(a.row)) || b.index - a.index)
      .slice(0, options.last);
  }
  return selected.sort((a, b) => a.index - b.index).map(({ row }) => row);
}

export function buildLayaReport(rows: ShadowRow[]): LayaReport {
  const kinds = {} as Record<ShadowKind, KindAgreement>;
  for (const kind of KINDS) {
    const compared = rows.filter((row) => kindOf(row) === kind && row.agreed !== null);
    const agreed = compared.filter((row) => row.agreed === true).length;
    const models: Record<string, ModelAgreement> = {};
    for (const row of compared) {
      const entry = (models[row.model ?? 'unknown'] ??= { samples: 0, agreed: 0, rate: null });
      entry.samples += 1;
      if (row.agreed === true) entry.agreed += 1;
    }
    for (const entry of Object.values(models)) entry.rate = entry.agreed / entry.samples;
    kinds[kind] = {
      models,
      samples: compared.length,
      agreed,
      rate: compared.length === 0 ? null : agreed / compared.length,
    };
  }

  const disagreements = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.agreed === false)
    .sort((a, b) => savedAt(b.row).localeCompare(savedAt(a.row)) || b.index - a.index)
    .slice(0, MAX_DISAGREEMENTS)
    .map(({ row }) => ({
      ticketId: row.ticketId,
      kind: kindOf(row),
      laya: describeDecision(kindOf(row), row.layaSize, row.layaRisky),
      cloud: describeDecision(kindOf(row), row.cloudSize, row.cloudRisky),
      at: savedAt(row),
    }));

  return {
    schemaVersion: 1,
    total: rows.length,
    kinds,
    disagreements,
    medianLatencyMs: {
      laya: median(rows.filter((row) => row.layaSize !== null).map((row) => row.layaLatencyMs)),
      cloud: median(rows.filter((row) => row.cloudStatus === 'answered').map((row) => row.cloudLatencyMs)),
    },
  };
}

export function printLayaReport(report: LayaReport, out: (line: string) => void): void {
  out(`Laya shadow report: ${report.total} shadow records`);
  for (const kind of KINDS) {
    const { samples, agreed, rate, models } = report.kinds[kind];
    const label = `${KIND_LABELS[kind]} agreement:`;
    if (rate === null) {
      out(`${label} no samples yet`);
    } else {
      out(`${label} ${(rate * 100).toFixed(1)}% (${agreed} of ${samples} samples)`);
    }
    for (const [model, entry] of Object.entries(models)) {
      out(`  ${model}: ${((entry.rate ?? 0) * 100).toFixed(1)}% (${entry.agreed} of ${entry.samples} samples)`);
    }
  }

  out('Recent disagreements:');
  if (report.disagreements.length === 0) out('  none');
  for (const item of report.disagreements) {
    out(`  #${item.ticketId} (${item.kind}): Laya ${item.laya}; cloud ${item.cloud}`);
  }

  out(`Median latency: Laya ${formatMedian(report.medianLatencyMs.laya)}, cloud ${formatMedian(report.medianLatencyMs.cloud)}`);
}

export function runLayaReport(
  dbPath: string,
  options: LayaReportOptions,
  out: (line: string) => void,
): void {
  if (options.since !== undefined && Number.isNaN(new Date(options.since).getTime())) {
    out(`Cannot read the --since date "${options.since}"; use a date like 2026-10-01`);
    process.exitCode = 1;
    return;
  }

  let rows: ShadowRow[] = [];
  if (existsSync(dbPath)) {
    const store = new ShadowStore(dbPath);
    try {
      rows = store.rows();
    } finally {
      store.close();
    }
  }
  if (rows.length === 0) {
    out('No shadow records yet');
    return;
  }

  const report = buildLayaReport(selectRows(rows, options));
  if (options.json) {
    out(JSON.stringify(report));
  } else {
    printLayaReport(report, out);
  }
}

/** The decision kinds as the CLI names them; the shadow report and decision log say `pass_fail`. */
const CLI_KINDS: Record<string, ShadowKind> = { triage: 'triage', routing: 'routing', passfail: 'pass_fail' };

function readRows(dbPath: string): ShadowRow[] {
  if (!existsSync(dbPath)) return [];
  const store = new ShadowStore(dbPath);
  try {
    return store.rows();
  } finally {
    store.close();
  }
}

/** `genesis laya mode <triage|routing|passfail> <shadow|live>`; going live is refused unless that kind's shadow agreement clears the gate. */
export function runLayaMode(
  kindName: string | undefined,
  mode: string | undefined,
  configPath: string,
  dbPath: string,
  out: (line: string) => void,
): void {
  const kind = kindName === undefined ? undefined : CLI_KINDS[kindName];
  if (!kind || (mode !== 'shadow' && mode !== 'live')) {
    out('usage: genesis laya mode [triage|routing|passfail] <shadow|live>');
    process.exitCode = 1;
    return;
  }

  let config;
  try {
    config = loadConfig(configPath);
  } catch (error) {
    out(`Cannot read the config: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  if (!config.local.laya) {
    out('local.laya is not set up in the config');
    process.exitCode = 1;
    return;
  }

  if (mode === 'live') {
    const gate = checkLiveGate(
      buildLayaReport(gateRows(readRows(dbPath))),
      {
        min_agreement: config.local.laya.live_min_agreement ?? DEFAULT_LIVE_MIN_AGREEMENT,
        min_samples: config.local.laya.live_min_samples ?? DEFAULT_LIVE_MIN_SAMPLES,
      },
      kind,
    );
    if (!gate.ok) {
      out(`Not switching ${kindName} to live: ${gate.message}`);
      process.exitCode = 1;
      return;
    }
  }

  const result = saveLayaMode(configPath, mode, kind);
  if (!result.ok) {
    out(`Could not save the config: ${result.message}`);
    process.exitCode = 1;
    return;
  }
  out(`${KIND_LABELS[kind]} mode is now ${mode}`);
}

/** `genesis laya status`: each decision kind's mode and shadow agreement. Makes no model calls. */
export function runLayaStatus(configPath: string, dbPath: string, out: (line: string) => void): void {
  let config;
  try {
    config = loadConfig(configPath);
  } catch (error) {
    out(`Cannot read the config: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  const report = buildLayaReport(readRows(dbPath));
  for (const kind of KINDS) {
    const mode = config.local.laya?.[MODE_KEYS[kind]] ?? 'shadow';
    const { samples, rate } = report.kinds[kind];
    const agreement = rate === null ? 'no samples yet' : `agreement ${(rate * 100).toFixed(1)}% (${samples} samples)`;
    out(`${KIND_LABELS[kind]}: ${mode}, ${agreement}`);
  }
}

/** Writes the kind's `local.laya` mode key; no gate check, so callers going live must check it first. */
export function saveLayaMode(
  configPath: string,
  mode: 'shadow' | 'live',
  kind: ShadowKind = 'triage',
): { ok: true } | { ok: false; message: string } {
  const result = saveConfigPatch(configPath, { changes: { local: { laya: { [MODE_KEYS[kind]]: mode } } } });
  if (!result.ok) {
    return { ok: false, message: result.errors.map((e) => `${e.path}: ${e.message}`).join('; ') };
  }
  return { ok: true };
}
