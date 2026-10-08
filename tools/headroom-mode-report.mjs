#!/usr/bin/env node
/**
 * Report for the Headroom mode test: compares worker sessions that went through the token-mode
 * Headroom with those on the normal cache-mode Headroom, from
 * .state/experiments/headroom-mode.jsonl, plus how each ticket ended (from the board).
 *   node tools/headroom-mode-report.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const file = join(root, '.state', 'experiments', 'headroom-mode.jsonl');
if (!existsSync(file)) {
  console.log('No sessions recorded yet.');
  process.exit(0);
}
const rows = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
let merged = new Set();
try {
  const db = new DatabaseSync(join(root, '.state', 'board.db'), { readOnly: true });
  merged = new Set(db.prepare("SELECT number FROM items WHERE kind='issue' AND labels LIKE '%genesis:merged%'").all().map((r) => r.number));
} catch {
  // no board: skip the merge column
}
const sum = (xs, k) => xs.reduce((n, r) => n + (r[k] ?? 0), 0);
for (const arm of ['cache', 'token']) {
  const s = rows.filter((r) => r.arm === arm);
  const tickets = new Set(s.map((r) => r.issue));
  const done = s.filter((r) => r.outcome === 'done').length;
  const fresh = sum(s, 'input');
  const reads = sum(s, 'cacheRead');
  const writes = sum(s, 'cacheWrite');
  const out = sum(s, 'output');
  const cost = sum(s, 'costUsd');
  const totalIn = fresh + reads + writes;
  console.log(`\n${arm.toUpperCase()} mode: ${s.length} worker sessions on ${tickets.size} tickets (${[...tickets].filter((t) => merged.has(t)).length} merged)`);
  if (s.length === 0) continue;
  console.log(`  finished with tests passing: ${done}/${s.length}`);
  console.log(`  turns per session: ${(sum(s, 'turns') / s.length).toFixed(1)}`);
  console.log(`  input per session: ${Math.round(totalIn / s.length).toLocaleString()} tokens (cache reads ${((reads / Math.max(1, totalIn)) * 100).toFixed(0)}%, cache writes ${((writes / Math.max(1, totalIn)) * 100).toFixed(0)}%, fresh ${((fresh / Math.max(1, totalIn)) * 100).toFixed(0)}%)`);
  console.log(`  output per session: ${Math.round(out / s.length).toLocaleString()} tokens`);
  console.log(`  cost per session at API prices: $${(cost / s.length).toFixed(2)}  (total $${cost.toFixed(2)})`);
}
