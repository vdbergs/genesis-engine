/**
 * Split links: which tickets the plan reviewer cut a parent into, kept in `.state/splits.json`.
 * The GitHub client lists open issues only, so a closed part cannot be looked up later; the
 * link is stored here, as `LunchStateStore` keeps lunch state. Once every part has merged the
 * parent is closed, so it no longer blocks the tickets that depend on it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitHubClient } from '../github/types.js';

const PARKED_LABEL = 'genesis:parked';
const NEEDS_YOU_LABEL = 'needs-you';

export class SplitStore {
  private readonly filePath: string;

  constructor(private readonly stateDir: string) {
    this.filePath = join(stateDir, 'splits.json');
  }

  /** Parent number to its part numbers; a missing or malformed file reads as empty. */
  all(): Record<number, number[]> {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Record<string, unknown> | null;
      const result: Record<number, number[]> = {};
      for (const [parent, parts] of Object.entries(parsed ?? {})) {
        if (Array.isArray(parts)) result[Number(parent)] = parts.filter((p): p is number => typeof p === 'number');
      }
      return result;
    } catch {
      return {};
    }
  }

  record(parent: number, parts: number[]): void {
    this.write({ ...this.all(), [parent]: parts });
  }

  /** Forget a parent once it is closed. */
  remove(parent: number): void {
    const all = this.all();
    delete all[parent];
    this.write(all);
  }

  partsOf(parent: number): number[] | undefined {
    return this.all()[parent];
  }

  parentOf(part: number): number | undefined {
    const found = Object.entries(this.all()).find(([, parts]) => parts.includes(part));
    return found ? Number(found[0]) : undefined;
  }

  private write(all: Record<number, number[]>): void {
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, this.filePath);
  }
}

/**
 * Close each stored split parent that is open and parked while none of its parts is open.
 * Parents that are already closed are forgotten. Returns the parents closed.
 */
export async function closeFinishedParents(
  github: GitHubClient,
  store: SplitStore,
  parents?: number[],
): Promise<number[]> {
  const all = store.all();
  const open = await github.listOpenIssues();
  const openByNumber = new Map(open.map((i) => [i.number, i]));
  const closed: number[] = [];
  for (const parent of parents ?? Object.keys(all).map(Number)) {
    const parts = all[parent];
    if (!parts) continue;
    try {
      const issue = openByNumber.get(parent);
      if (!issue) {
        store.remove(parent);
        continue;
      }
      if (!issue.labels.includes(PARKED_LABEL) || parts.some((p) => openByNumber.has(p))) continue;
      for (const label of [PARKED_LABEL, NEEDS_YOU_LABEL]) {
        try {
          await github.removeLabel(parent, label);
        } catch {
          // the label may already be gone; the close is what counts
        }
      }
      await github.comment(parent, `All parts merged: ${parts.map((p) => `#${p}`).join(', ')}`);
      await github.closeIssue(parent);
      store.remove(parent);
      closed.push(parent);
    } catch (error) {
      console.error(`Could not close split parent #${parent}:`, error);
    }
  }
  return closed;
}
