import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const STATUSES = ['covered', 'partial', 'gap'] as const;
export type ParityStatus = (typeof STATUSES)[number];

export interface ParityEntry {
  duty: string;
  /** Repo path of the Genesis Engine component that replaces the duty, or `none`. */
  replacement: string;
  status: ParityStatus;
}

export interface ParityResult {
  ok: boolean;
  /** Duties that are not yet covered by a replacement. */
  gaps: ParityEntry[];
}

export function parseManifest(text: string): ParityEntry[] {
  const raw = (parse(text) ?? []) as unknown;
  if (!Array.isArray(raw)) throw new Error('manifest must be a list of entries');
  const seen = new Set<string>();
  return raw.map((item: Record<string, unknown>, i) => {
    const { duty, replacement, status } = item ?? {};
    const n = i + 1;
    const name = duty ? String(duty).trim() : '';
    if (!name) throw new Error(`entry ${n} needs a duty`);
    if (!replacement || !String(replacement).trim()) {
      throw new Error(`entry ${n} (${name}) needs a replacement`);
    }
    if (!status) throw new Error(`entry ${n} (${name}) needs a status`);
    if (!(STATUSES as readonly unknown[]).includes(status)) {
      const given = String(status);
      throw new Error(
        `entry ${n} (${name}) has unknown status: ${given} (use ${STATUSES.join(', ')})`,
      );
    }
    if (seen.has(name)) throw new Error(`duplicate duty: ${name}`);
    seen.add(name);
    return { duty: name, replacement: String(replacement).trim(), status: status as ParityStatus };
  });
}

export function loadManifest(path: string): ParityEntry[] {
  return parseManifest(readFileSync(path, 'utf8'));
}

export function checkParity(entries: ParityEntry[]): ParityResult {
  const gaps = entries.filter((e) => e.replacement === 'none' || e.status !== 'covered');
  return { ok: gaps.length === 0, gaps };
}
