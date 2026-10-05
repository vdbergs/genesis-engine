import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { Reference } from './scan.js';

export interface AllowlistEntry {
  file: string;
  /** Literal substring of the referencing line (not a regex). */
  match: string;
  reason: string;
}

export interface GateResult {
  ok: boolean;
  /** References with no allowlist entry. */
  unlisted: Reference[];
  /** Allowlist entries that match no reference. */
  stale: AllowlistEntry[];
}

export function parseAllowlist(text: string): AllowlistEntry[] {
  const raw = (parse(text) ?? []) as unknown;
  if (!Array.isArray(raw)) throw new Error('allowlist must be a list of entries');
  const seen = new Set<string>();
  return raw.map((item: Partial<AllowlistEntry>, i) => {
    const { file, match, reason } = item ?? {};
    if (!file || !match) throw new Error(`allowlist entry ${i + 1} needs a file and a match`);
    if (!reason || !String(reason).trim()) throw new Error(`allowlist entry ${i + 1} (${file}) needs a reason`);
    const key = `${file}\n${match}`;
    if (seen.has(key)) throw new Error(`duplicate allowlist entry for ${file}: ${match}`);
    seen.add(key);
    return { file, match, reason: String(reason).trim() };
  });
}

export function loadAllowlist(path: string): AllowlistEntry[] {
  return parseAllowlist(readFileSync(path, 'utf8'));
}

export function findEntry(ref: Reference, allowlist: AllowlistEntry[]): AllowlistEntry | undefined {
  return allowlist.find((e) => e.file === ref.file && ref.text.includes(e.match));
}

export function checkAgainstAllowlist(refs: Reference[], allowlist: AllowlistEntry[]): GateResult {
  const unlisted = refs.filter((ref) => !findEntry(ref, allowlist));
  const stale = allowlist.filter((e) => !refs.some((ref) => ref.file === e.file && ref.text.includes(e.match)));
  return { ok: unlisted.length === 0 && stale.length === 0, unlisted, stale };
}
