import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ShadowStore } from './shadow.js';

describe('ShadowStore laya_live', () => {
  it('opens a database without fallback_reason and reads old rows back without a reason', () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-shadow-')), 'laya-shadow.db');
    const old = new DatabaseSync(dbPath);
    old.exec(`
      CREATE TABLE laya_live (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        decided_by TEXT NOT NULL,
        fallback INTEGER NOT NULL,
        reason TEXT,
        size TEXT NOT NULL,
        risky INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO laya_live (ticket_id, decided_by, fallback, reason, size, risky, created_at)
        VALUES (1, 'cloud', 1, 'Ollama unreachable at x', 'small', 0, '2026-10-01T00:00:00.000Z');
    `);
    old.close();

    const store = new ShadowStore(dbPath);
    try {
      store.saveLive({ ticketId: 2, decidedBy: 'cloud', fallback: true, reason: 'bad', fallbackReason: 'invalid_output', size: 'small', risky: false });
      const [first, second] = store.liveDecisions();
      expect(first).toMatchObject({ ticketId: 1, fallback: true });
      expect(first!.fallbackReason).toBeUndefined();
      expect(second).toMatchObject({ ticketId: 2, fallbackReason: 'invalid_output' });
    } finally {
      store.close();
    }
  });
});
