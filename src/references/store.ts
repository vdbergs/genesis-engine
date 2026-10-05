/** Store for reference metadata and state. */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Reference } from './types.js';

/** Reads and manages reference metadata. */
export class ReferenceStore {
  private referencesDir: string;
  private stateFilePath: string;

  constructor(options: { referencesDir: string; stateDir: string }) {
    this.referencesDir = options.referencesDir;
    this.stateFilePath = join(options.stateDir, 'references.json');
  }

  /** Get the next reference number (zero-padded to 2 digits). */
  getNextNumber(): string {
    try {
      const files = readdirSync(this.referencesDir);
      let maxNum = 0;

      for (const file of files) {
        const match = file.match(/^(\d{2})-/);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num > maxNum) {
            maxNum = num;
          }
        }
      }

      return String(maxNum + 1).padStart(2, '0');
    } catch {
      return '01';
    }
  }

  /** Parse a filename like "04-factory-cutaway.png" into name and number. */
  parseFileName(filename: string): { number: string; name: string } | null {
    const match = filename.match(/^(\d{2})-(.+)\.(png|jpg|jpeg|svg)$/i);
    if (!match) {
      return null;
    }
    return { number: match[1], name: match[2] };
  }

  /** List all references found in the references directory. */
  listReferences(): Reference[] {
    try {
      const files = readdirSync(this.referencesDir);
      const refs: Reference[] = [];

      for (const file of files) {
        if (!file.endsWith('.png') && !file.endsWith('.jpg') && !file.endsWith('.jpeg')) {
          continue;
        }

        const parsed = this.parseFileName(file);
        if (!parsed) {
          continue;
        }

        const mdFile = `${parsed.number}-${parsed.name}.md`;
        const mdPath = join(this.referencesDir, mdFile);

        let status: 'new' | 'briefed' | 'applied' = 'new';
        let briefComplete = false;
        let stylesUpdated = false;

        try {
          const mdContent = readFileSync(mdPath, 'utf8');
          // Check if brief is completed (has content beyond the stub)
          if (mdContent.length > 200 && mdContent.includes('## Take from it')) {
            briefComplete = true;
            status = 'briefed';
          }
          // Check if styles have been updated (this would need to track asset-list/style-guide changes)
          if (mdContent.includes('applied') || mdContent.includes('style-guide')) {
            stylesUpdated = true;
            status = 'applied';
          }
        } catch {
          // MD file doesn't exist yet or couldn't be read
        }

        refs.push({
          number: parseInt(parsed.number, 10),
          name: parsed.name,
          status,
          addedAt: new Date().toISOString(),
          issueNumbers: [],
          briefComplete,
          stylesUpdated,
        });
      }

      return refs.sort((a, b) => a.number - b.number);
    } catch {
      return [];
    }
  }

  /** Get a reference by number. */
  getReference(number: number): Reference | null {
    const refs = this.listReferences();
    return refs.find((r) => r.number === number) ?? null;
  }

  /** Save reference metadata to state. */
  saveReference(ref: Reference): void {
    let state: { references: Reference[] } = { references: [] };
    try {
      const content = readFileSync(this.stateFilePath, 'utf8');
      state = JSON.parse(content);
    } catch {
      // File doesn't exist or is invalid, start fresh
    }

    const existing = state.references.findIndex((r) => r.number === ref.number);
    if (existing >= 0) {
      state.references[existing] = ref;
    } else {
      state.references.push(ref);
    }

    mkdirSync(dirname(this.stateFilePath), { recursive: true });
    writeFileSync(this.stateFilePath, JSON.stringify(state, null, 2));
  }
}
