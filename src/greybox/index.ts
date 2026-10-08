/**
 * The greybox gate: no painterly or final-art work until the owner signs off the greybox,
 * and then one such ticket in progress at a time.
 *
 * The sign-off is a small JSON file next to the board (`<stateDir>/greybox-signoff.json`),
 * written by `genesis greybox signoff`. Everything that enforces the gate reads it on each
 * check, so a running `genesis run` sees a sign-off recorded later.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boardColumn, type LocalBoard } from '../board/index.js';

export const GREYBOX_SIGNOFF_FILE = 'greybox-signoff.json';

/** Labels the gate holds back. */
export const GATED_LABELS = ['painterly', 'final-art'];
/** The greybox itself is never held back, whatever else it is labelled. */
export const GREYBOX_LABEL = 'greybox';

export interface GreyboxSignoff {
  /** Who signed off. */
  by: string;
  /** When, as an ISO timestamp. */
  at: string;
  note: string;
}

export interface GreyboxSignoffStoreOptions {
  /** The state directory (where `board.db` lives). */
  stateDir: string;
}

/** The owner's greybox sign-off on disk; reads go to disk, writes are atomic. */
export class GreyboxSignoffStore {
  private readonly filePath: string;

  constructor(options: GreyboxSignoffStoreOptions) {
    this.filePath = join(options.stateDir, GREYBOX_SIGNOFF_FILE);
  }

  /** The sign-off, or undefined while there is none. */
  get(): GreyboxSignoff | undefined {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<GreyboxSignoff> | null;
      if (parsed && typeof parsed.by === 'string' && typeof parsed.at === 'string') {
        return { by: parsed.by, at: parsed.at, note: typeof parsed.note === 'string' ? parsed.note : '' };
      }
      console.warn(`Greybox sign-off file ${this.filePath} is malformed, treating it as not signed off`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to read the greybox sign-off from ${this.filePath}: ${String(error)}`);
      }
    }
    return undefined;
  }

  signedOff(): boolean {
    return this.get() !== undefined;
  }

  /** Record a sign-off; a later one replaces it. */
  record(by: string, note = '', now: Date = new Date()): GreyboxSignoff {
    const signoff: GreyboxSignoff = { by, at: now.toISOString(), note };
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(signoff, null, 2));
    renameSync(tmp, this.filePath);
    return signoff;
  }
}

/** Whether labels put a ticket behind the gate: painterly or final-art, and not greybox. */
export function isGated(labels: string[]): boolean {
  const names = labels.map((l) => l.trim().toLowerCase());
  if (names.includes(GREYBOX_LABEL)) return false;
  return names.some((l) => GATED_LABELS.includes(l));
}

/** Why a gated ticket cannot leave Parked yet. */
export function parkedMessage(number: number): string {
  return `painterly/final-art ticket #${number} stays Parked until greybox sign-off`;
}

/**
 * Open gated tickets in progress: running in the loop right now, or in the board's
 * In progress column.
 */
export function gatedInProgress(board: LocalBoard, inFlight: () => Array<{ issue: number }>): Set<number> {
  const out = new Set<number>();
  for (const { issue } of inFlight()) {
    const t = board.get(issue);
    if (t && t.state === 'open' && isGated(t.labels)) out.add(issue);
  }
  for (const t of board.list('issue')) {
    if (t.state === 'open' && isGated(t.labels) && boardColumn(t) === 'in-progress') out.add(t.number);
  }
  return out;
}

/**
 * Whether a ticket may start: anything not gated may; a gated one needs the sign-off and
 * no other gated ticket in progress (it does not count against itself).
 */
export function mayStart(issue: { number: number; labels: string[] }, inProgress: Iterable<number>, signedOff: boolean): boolean {
  if (!isGated(issue.labels)) return true;
  if (!signedOff) return false;
  for (const n of inProgress) if (n !== issue.number) return false;
  return true;
}

/** The run loop's gate: reads the sign-off and the board on every call. */
export function greyboxIssueFilter(
  board: LocalBoard,
  inFlight: () => Array<{ issue: number }>,
  signoff: Pick<GreyboxSignoffStore, 'signedOff'>,
): (issue: { number: number; labels: string[] }) => boolean {
  return (issue) => !isGated(issue.labels) || mayStart(issue, gatedInProgress(board, inFlight), signoff.signedOff());
}
