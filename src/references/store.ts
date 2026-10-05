/** Reads the reference board from the files in the references folder. The files are the only state. */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Reference, ReferenceStatus } from './types.js';

/** Marker the brief stub carries until the CEO replaces it with the real brief. */
export const BRIEF_STUB_MARKER = '<!-- brief-stub -->';

const IMAGE_FILE = /^(\d+)-(.+)\.(png|jpe?g)$/i;

/** Parse a filename like "04-factory-cutaway.png" into its number and name. */
export function parseImageFileName(filename: string): { number: number; name: string } | null {
  const match = IMAGE_FILE.exec(filename);
  if (!match) return null;
  return { number: Number.parseInt(match[1], 10), name: match[2] };
}

/** Derive a status from a brief's text: the stub marker means new, "**Status:** applied" means applied. */
export function briefStatus(brief: string | null): ReferenceStatus {
  if (brief === null) return 'new';
  if (brief.includes(BRIEF_STUB_MARKER)) return 'new';
  if (/^\*\*Status:\*\*\s*applied\b/im.test(brief)) return 'applied';
  return 'briefed';
}

/** Issue numbers named on the brief's "**Issues:**" line. */
export function briefIssues(brief: string | null): number[] {
  const line = brief?.match(/^\*\*Issues:\*\*(.*)$/im)?.[1] ?? '';
  const numbers = [...line.matchAll(/#(\d+)/g)].map((m) => Number.parseInt(m[1], 10));
  return [...new Set(numbers)];
}

/** The date on the brief's "**Added:**" line, if any. */
export function briefAdded(brief: string | null): string | null {
  return brief?.match(/^\*\*Added:\*\*\s*(\d{4}-\d{2}-\d{2})/im)?.[1] ?? null;
}

/** Largest reference number used by any file in a folder (0 when none). */
export function highestNumber(referencesDir: string): number {
  if (!existsSync(referencesDir)) return 0;
  let max = 0;
  for (const file of readdirSync(referencesDir)) {
    const match = /^(\d+)-/.exec(file);
    if (match) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  return max;
}

/** Reads references from a references folder. */
export class ReferenceStore {
  private readonly referencesDir: string;

  constructor(options: { referencesDir: string }) {
    this.referencesDir = options.referencesDir;
  }

  /** The next free reference number, zero-padded to at least two digits. */
  getNextNumber(): string {
    return String(highestNumber(this.referencesDir) + 1).padStart(2, '0');
  }

  /** All references in the folder, by number. */
  listReferences(): Reference[] {
    if (!existsSync(this.referencesDir)) return [];
    const refs: Reference[] = [];
    for (const file of readdirSync(this.referencesDir)) {
      const parsed = parseImageFileName(file);
      if (!parsed) continue;

      const briefFile = `${file.replace(/\.[^.]+$/, '')}.md`;
      let brief: string | null = null;
      try {
        brief = readFileSync(join(this.referencesDir, briefFile), 'utf8');
      } catch {
        // No brief yet: the reference is new.
      }

      refs.push({
        number: parsed.number,
        name: parsed.name,
        status: briefStatus(brief),
        addedAt:
          briefAdded(brief) ?? statSync(join(this.referencesDir, file)).mtime.toISOString().slice(0, 10),
        issueNumbers: briefIssues(brief),
        imageFile: file,
        briefFile,
      });
    }
    return refs.sort((a, b) => a.number - b.number);
  }

  /** A reference by number, or null. */
  getReference(number: number): Reference | null {
    return this.listReferences().find((r) => r.number === number) ?? null;
  }
}
