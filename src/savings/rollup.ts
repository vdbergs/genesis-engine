/**
 * Headroom savings rollup: ledger rows grouped by role and model over a time window, with local
 * model calls left out because they never go through Headroom.
 */

import type { SavingsTotals } from '../check/savings.js';
import type { ModelsConfig } from '../config/types.js';
import type { LedgerRow } from './ledger.js';

export interface RollupGroup extends SavingsTotals {
  role: string;
  model: string;
}

export interface SavingsRollup {
  schemaVersion: 1;
  /** ISO start of the window (inclusive). */
  since: string;
  /** ISO end of the window (exclusive). */
  until: string;
  groups: RollupGroup[];
}

export interface RollupOptions {
  sinceMs: number;
  untilMs: number;
  /** Model names (config keys and ids) of local models; their rows are left out. */
  localModels?: ReadonlySet<string>;
}

/** Config keys and ids of every local (Ollama or SystemOne) model in `models:`. */
export function localModelNames(models: Partial<ModelsConfig> | undefined): Set<string> {
  const names = new Set<string>();
  for (const [key, entry] of Object.entries(models ?? {})) {
    if (entry && (entry.provider === 'ollama' || entry.provider === 'local-systemone')) {
      names.add(key);
      names.add(entry.id);
    }
  }
  return names;
}

function add(group: RollupGroup, row: LedgerRow): void {
  group.tokensBefore += row.tokensBefore;
  group.tokensAfter += row.tokensAfter;
  group.saved += row.saved;
  group.calls += 1;
  group.percentSaved = group.tokensBefore > 0 ? Math.round((group.saved / group.tokensBefore) * 1000) / 10 : 0;
}

/** Group rows saved in `[sinceMs, untilMs)` by role and model, sorted by role then model. */
export function rollupLedger(rows: LedgerRow[], options: RollupOptions): SavingsRollup {
  const groups = new Map<string, RollupGroup>();
  for (const row of rows) {
    if (row.createdAt === undefined) continue;
    const at = Date.parse(row.createdAt);
    if (!(at >= options.sinceMs && at < options.untilMs)) continue;
    if (options.localModels?.has(row.model)) continue;
    const key = JSON.stringify([row.stage, row.model]);
    let group = groups.get(key);
    if (!group) {
      group = { role: row.stage, model: row.model, calls: 0, tokensBefore: 0, tokensAfter: 0, saved: 0, percentSaved: 0 };
      groups.set(key, group);
    }
    add(group, row);
  }
  return {
    schemaVersion: 1,
    since: new Date(options.sinceMs).toISOString(),
    until: new Date(options.untilMs).toISOString(),
    groups: [...groups.values()].sort((a, b) => a.role.localeCompare(b.role) || a.model.localeCompare(b.model)),
  };
}
