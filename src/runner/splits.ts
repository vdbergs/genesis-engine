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

  /** Branch a visual set collects its merged parts on, until the last part ships the set. */
  setBranch(parent: number): string {
    return `genesis/set-${parent}`;
  }

  /** Parents that form a visual set, with the parts already merged into the set branch. */
  sets(): Record<number, number[]> {
    try {
      const parsed = JSON.parse(readFileSync(this.setsPath, 'utf8')) as Record<string, unknown> | null;
      const result: Record<number, number[]> = {};
      for (const [parent, merged] of Object.entries(parsed ?? {})) {
        if (Array.isArray(merged)) result[Number(parent)] = merged.filter((p): p is number => typeof p === 'number');
      }
      return result;
    } catch {
      return {};
    }
  }

  /** The parent's parts form a visual set: they go live together. */
  markSet(parent: number): void {
    const sets = this.sets();
    if (!sets[parent]) this.writeSets({ ...sets, [parent]: [] });
  }

  isSet(parent: number): boolean {
    return this.sets()[parent] !== undefined;
  }

  /** A part's PR merged into the set branch. */
  markMerged(parent: number, part: number): void {
    const sets = this.sets();
    const merged = sets[parent] ?? [];
    if (!merged.includes(part)) this.writeSets({ ...sets, [parent]: [...merged, part] });
  }

  /** Every other part is already merged into the set branch (failed, cooling or closed-unmerged parts do not count). */
  isLastPart(parent: number, part: number): boolean {
    const merged = this.sets()[parent] ?? [];
    const parts = this.partsOf(parent) ?? [];
    return parts.length > 0 && parts.every((p) => p === part || merged.includes(p));
  }

  /** The set shipped to main: forget it. */
  removeSet(parent: number): void {
    const sets = this.sets();
    delete sets[parent];
    this.writeSets(sets);
  }

  /** Merged parts whose set has not reached main yet: part number to its parent. */
  waitingParts(): Record<number, number> {
    const result: Record<number, number> = {};
    for (const [parent, merged] of Object.entries(this.sets())) {
      for (const part of merged) result[part] = Number(parent);
    }
    return result;
  }

  private get setsPath(): string {
    return join(this.stateDir, 'sets.json');
  }

  private writeSets(sets: Record<number, number[]>): void {
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.setsPath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(sets, null, 2));
    renameSync(tmp, this.setsPath);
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
