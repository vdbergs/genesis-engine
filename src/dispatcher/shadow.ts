/**
 * Laya shadow mode: the cloud model answers the same triage question through the Headroom proxy,
 * and each triage's pair of answers is saved to a local SQLite table for `genesis laya report`.
 * The shadow answer is informational; the factory only uses Laya's decision.
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FallbackReason } from '../events/types.js';
import type { ModelClientSettings } from '../providers/client-factory.js';
import { ProviderError } from '../providers/types.js';
import type { IssueClassification } from './classify.js';

export type Size = IssueClassification['size'];

export interface CloudAnswer {
  score: number;
  risky: boolean;
}

export interface CloudDecider {
  decide(ticket: string): Promise<CloudAnswer>;
}

export type ShadowKind = 'triage' | 'routing' | 'pass_fail';

/** `shadow` for shadow-mode pairs, `live-sample` for live Laya decisions sampled by the drift watch. */
export type ShadowSource = 'shadow' | 'live-sample';

export interface ShadowRow {
  /** Which decision this compares; rows saved without one are triage. */
  kind?: ShadowKind;
  /** Where the pair came from; rows saved without one are shadow. */
  source?: ShadowSource;
  /** ISO time the row was saved; the store sets it when left out. */
  createdAt?: string;
  ticketId: number;
  /** The Laya model that answered; rows saved before models were recorded have none. */
  model?: string;
  layaSize: Size | null;
  layaRisky: boolean | null;
  layaLatencyMs: number;
  cloudSize: Size | null;
  cloudRisky: boolean | null;
  cloudLatencyMs: number;
  cloudStatus: 'answered' | 'missing';
  agreed: boolean | null;
}

export interface ShadowSink {
  save(row: ShadowRow): void;
}

/** One live triage decision; `fallback` is true when Laya failed and the cloud (or the rules) decided. */
export interface LiveRecord {
  ticketId: number;
  /** The Laya model that answered (or failed to). */
  model?: string;
  decidedBy: 'laya' | 'cloud' | 'rules';
  fallback: boolean;
  /** Why Laya was passed over; null when Laya decided. */
  reason: string | null;
  /** `laya` when Laya decided, `cloud-fallback` when anything else did. */
  source?: 'laya' | 'cloud-fallback';
  /** Why the cloud replaced Laya; unset when Laya decided and on rows saved before reasons were recorded. */
  fallbackReason?: FallbackReason;
  size: Size;
  risky: boolean;
  createdAt?: string;
}

export interface LiveSink {
  saveLive(record: LiveRecord): void;
}

const QUESTION =
  'Answer with only JSON and no other text: {"score": <number from 0 (trivial) to 1 (very hard) for how hard this change is to make>, "risky": <true if the change touches authentication, payments, data migrations or deleting data, otherwise false>}';

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export class CloudShadowDecider implements CloudDecider {
  constructor(
    private readonly client: ModelClientSettings,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {}

  async decide(ticket: string): Promise<CloudAnswer> {
    const response = await fetch(`${this.client.baseUrl.replace(/\/+$/, '')}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...this.client.headers('laya-shadow'),
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 100,
        messages: [{ role: 'user', content: `${ticket}\n\n${QUESTION}` }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new ProviderError('ProviderError', `Cloud shadow returned ${response.status}`);
    }

    const body = (await response.json()) as { content?: { type?: string; text?: string }[] };
    const text = (body.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
    let fields: { score?: unknown; risky?: unknown };
    try {
      fields = JSON.parse(text) as { score?: unknown; risky?: unknown };
    } catch {
      throw new ProviderError('ProviderError', 'Cloud shadow answer is not JSON');
    }
    if (!isProbability(fields.score) || typeof fields.risky !== 'boolean') {
      throw new ProviderError('ProviderError', 'Cloud shadow answer has the wrong fields');
    }
    return { score: fields.score, risky: fields.risky };
  }
}

interface ShadowDbRow {
  ticket_id: number;
  laya_size: Size | null;
  laya_risky: number | null;
  laya_latency_ms: number;
  cloud_size: Size | null;
  cloud_risky: number | null;
  cloud_latency_ms: number;
  cloud_status: 'answered' | 'missing';
  agreed: number | null;
  model: string | null;
  kind: ShadowKind;
  source: ShadowSource;
  created_at: string;
}

export function defaultShadowDbPath(): string {
  return join(homedir(), '.genesis', 'state', 'laya-shadow.db');
}

export class ShadowStore implements ShadowSink, LiveSink {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS laya_shadow (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        laya_size TEXT,
        laya_risky INTEGER,
        laya_latency_ms REAL NOT NULL,
        cloud_size TEXT,
        cloud_risky INTEGER,
        cloud_latency_ms REAL NOT NULL,
        cloud_status TEXT NOT NULL CHECK (cloud_status IN ('answered', 'missing')),
        agreed INTEGER,
        created_at TEXT NOT NULL
      )
    `);
    const columns = this.db.prepare('PRAGMA table_info(laya_shadow)').all() as unknown as { name: string }[];
    if (!columns.some((column) => column.name === 'kind')) {
      this.db.exec(`ALTER TABLE laya_shadow ADD COLUMN kind TEXT NOT NULL DEFAULT 'triage'`);
    }
    if (!columns.some((column) => column.name === 'source')) {
      this.db.exec(`ALTER TABLE laya_shadow ADD COLUMN source TEXT NOT NULL DEFAULT 'shadow'`);
    }
    if (!columns.some((column) => column.name === 'model')) {
      this.db.exec('ALTER TABLE laya_shadow ADD COLUMN model TEXT');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS laya_live (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        decided_by TEXT NOT NULL CHECK (decided_by IN ('laya', 'cloud', 'rules')),
        fallback INTEGER NOT NULL,
        reason TEXT,
        size TEXT NOT NULL,
        risky INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    const liveColumns = this.db.prepare('PRAGMA table_info(laya_live)').all() as unknown as { name: string }[];
    if (!liveColumns.some((column) => column.name === 'source')) {
      this.db.exec(`ALTER TABLE laya_live ADD COLUMN source TEXT NOT NULL DEFAULT 'laya'`);
    }
    if (!liveColumns.some((column) => column.name === 'model')) {
      this.db.exec('ALTER TABLE laya_live ADD COLUMN model TEXT');
    }
    if (!liveColumns.some((column) => column.name === 'fallback_reason')) {
      this.db.exec('ALTER TABLE laya_live ADD COLUMN fallback_reason TEXT');
    }
  }

  save(row: ShadowRow): void {
    this.db
      .prepare(
        `INSERT INTO laya_shadow (ticket_id, laya_size, laya_risky, laya_latency_ms, cloud_size, cloud_risky,
          cloud_latency_ms, cloud_status, agreed, created_at, kind, source, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.ticketId,
        row.layaSize,
        row.layaRisky === null ? null : Number(row.layaRisky),
        row.layaLatencyMs,
        row.cloudSize,
        row.cloudRisky === null ? null : Number(row.cloudRisky),
        row.cloudLatencyMs,
        row.cloudStatus,
        row.agreed === null ? null : Number(row.agreed),
        row.createdAt ?? new Date().toISOString(),
        row.kind ?? 'triage',
        row.source ?? 'shadow',
        row.model ?? null,
      );
  }

  saveLive(record: LiveRecord): void {
    this.db
      .prepare(
        `INSERT INTO laya_live (ticket_id, decided_by, fallback, reason, size, risky, created_at, source, model, fallback_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.ticketId,
        record.decidedBy,
        Number(record.fallback),
        record.reason,
        record.size,
        Number(record.risky),
        record.createdAt ?? new Date().toISOString(),
        record.source ?? (record.fallback ? 'cloud-fallback' : 'laya'),
        record.model ?? null,
        record.fallbackReason ?? null,
      );
  }

  /** Live decisions in the order saved, fallbacks included. */
  liveDecisions(): LiveRecord[] {
    const found = this.db
      .prepare('SELECT ticket_id, decided_by, fallback, reason, source, model, fallback_reason, size, risky, created_at FROM laya_live ORDER BY id')
      .all() as unknown as {
      ticket_id: number;
      decided_by: LiveRecord['decidedBy'];
      fallback: number;
      reason: string | null;
      source: NonNullable<LiveRecord['source']>;
      model: string | null;
      fallback_reason: FallbackReason | null;
      size: Size;
      risky: number;
      created_at: string;
    }[];
    return found.map((row) => ({
      ticketId: row.ticket_id,
      decidedBy: row.decided_by,
      fallback: row.fallback === 1,
      reason: row.reason,
      source: row.source,
      ...(row.model !== null && { model: row.model }),
      ...(row.fallback_reason !== null && { fallbackReason: row.fallback_reason }),
      size: row.size,
      risky: row.risky === 1,
      createdAt: row.created_at,
    }));
  }

  rows(): ShadowRow[] {
    const found = this.db
      .prepare(
        `SELECT ticket_id, laya_size, laya_risky, laya_latency_ms, cloud_size, cloud_risky, cloud_latency_ms,
          cloud_status, agreed, kind, source, model, created_at FROM laya_shadow ORDER BY id`,
      )
      .all() as unknown as ShadowDbRow[];
    return found.map((row) => ({
      ticketId: row.ticket_id,
      layaSize: row.laya_size,
      layaRisky: row.laya_risky === null ? null : row.laya_risky === 1,
      layaLatencyMs: row.laya_latency_ms,
      cloudSize: row.cloud_size,
      cloudRisky: row.cloud_risky === null ? null : row.cloud_risky === 1,
      cloudLatencyMs: row.cloud_latency_ms,
      cloudStatus: row.cloud_status,
      agreed: row.agreed === null ? null : row.agreed === 1,
      kind: row.kind,
      source: row.source,
      ...(row.model !== null && { model: row.model }),
      createdAt: row.created_at,
    }));
  }

  /**
   * The last `limit` sampled live triage pairs with an agreement, oldest first; `seq` is the row id.
   * Only samples saved after the latest shadow-mode triage row count: older ones belong to an earlier live spell.
   * So after a drift trip, going live again with no new shadow-mode rows keeps the drifted window, and the watch
   * trips again on its next sample; new shadow-mode rows are the fresh evidence that clears it.
   */
  liveSamples(limit: number): { seq: number; agreed: boolean }[] {
    const found = this.db
      .prepare(
        `SELECT id, agreed FROM laya_shadow
         WHERE kind = 'triage' AND source = 'live-sample' AND agreed IS NOT NULL
           AND id > COALESCE((SELECT MAX(id) FROM laya_shadow WHERE kind = 'triage' AND source = 'shadow'), 0)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as { id: number; agreed: number }[];
    return found.reverse().map((row) => ({ seq: row.id, agreed: row.agreed === 1 }));
  }

  close(): void {
    this.db.close();
  }
}
