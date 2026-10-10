/**
 * Pending changes: what has merged to local main since the running build started.
 *
 * Genesis merges changes to itself all day, but the process keeps the code it started with.
 * The tracker records the commit of the running build at start, and on each tick lists the
 * commits since then that touched runtime code (docs-only and tests-only commits do not count),
 * each classed urgent or routine by the labels of the ticket it came from. Read-only: git
 * `rev-parse` and `log` through an injectable runner; nothing restarts and nothing is filed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnGitRunner, type GitRunner } from '../git/worktrees.js';

/** Name of the file, in the state folder, holding the commit the running build started from. */
export const PENDING_BASELINE_FILE = 'pending-baseline.json';

export type Urgency = 'urgent' | 'routine';

export interface PendingChange {
  sha: string;
  /** The ticket in the commit subject's `(#N)`, when there is one. */
  ticket: number | null;
  urgency: Urgency;
  /** Epoch ms of the commit. */
  at: number;
}

export interface PendingState {
  changes: PendingChange[];
  /** Epoch ms of the oldest waiting change, or null when none waits. */
  oldestAt: number | null;
}

/** The only ticket label that makes a waiting change urgent: a fix to genesis run itself. */
export const URGENT_LABEL = 'restart-now';

/** The tools/ start scripts that are runtime (tools/start*.ps1 and tools/start*.sh). */
const START_SCRIPT = /^tools\/start[^/]*\.(ps1|sh)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const normalise = (file: string): string => file.replace(/\\/g, '/');

/** True when a commit touching these files changes what the running process executes. */
export function classifyCommit(files: readonly string[]): boolean {
  return files.map(normalise).some((file) => {
    if (TEST_FILE.test(file)) return false;
    if (file.endsWith('.md') || file.startsWith('docs/') || file.startsWith('client/e2e/')) return false;
    return (
      file.startsWith('src/') || file.startsWith('client/src/') || file === 'genesis.config.yaml' || START_SCRIPT.test(file)
    );
  });
}

/** The ticket number in a subject like `Title (#12, round 1) (#34)`: the last `(#N` wins (the PR). */
export function ticketOf(subject: string): number | null {
  const matches = [...subject.matchAll(/\(#(\d+)/g)];
  const last = matches[matches.length - 1];
  return last ? Number(last[1]) : null;
}

/** Urgent only when the ticket carries the restart-now label (the owner or the Chief Engineer sets it). */
export function isUrgent(labels: readonly string[]): boolean {
  return labels.some((label) => label.toLowerCase() === URGENT_LABEL);
}

/** `HH:MM` in local time. */
export function formatClock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "N changes waiting to go live (since HH:MM)", shared by HQ and the CEO context. */
export function formatPendingText(count: number, oldestAt: number | null): string {
  const since = oldestAt === null ? '' : ` (since ${formatClock(oldestAt)})`;
  return `${count} ${count === 1 ? 'change' : 'changes'} waiting to go live${since}`;
}

/** The CEO context section; empty when nothing waits. */
export function pendingChangeLines(state: PendingState): string[] {
  if (state.changes.length === 0) return [];
  const urgent = state.changes.filter((c) => c.urgency === 'urgent');
  const routine = state.changes.filter((c) => c.urgency === 'routine');
  const list = (items: PendingChange[]): string =>
    items.map((c) => (c.ticket === null ? c.sha.slice(0, 7) : `#${c.ticket}`)).join(', ');
  return [
    '## Changes waiting to go live',
    formatPendingText(state.changes.length, state.oldestAt),
    `- Urgent: ${urgent.length}${urgent.length ? ` (${list(urgent)})` : ''}`,
    `- Routine: ${routine.length}${routine.length ? ` (${list(routine)})` : ''}`,
  ];
}

export interface PendingTrackerOptions {
  repoRoot: string;
  /** Labels of a board ticket; a missing ticket reads as no labels (routine). */
  labelsOf: (ticket: number) => readonly string[];
  git?: GitRunner;
  /** Compared ref; local main by name. */
  branch?: string;
  /** Minimum ms between git runs; refreshes inside it reuse the last result. */
  minIntervalMs?: number;
  now?: () => number;
  /** File the baseline commit is saved to, so `genesis check` (another process) can read it. */
  baselinePath?: string;
}

export interface PendingStatus {
  due: boolean;
  count: number;
  /** Epoch ms the first change since the baseline was seen, or null when none is due. */
  detectedAt: number | null;
}

/** Whether a restart is due, how many commits wait, and when the first was seen. */
export function pendingStatus(state: PendingState, detectedAt: number | null): PendingStatus {
  const due = state.changes.length > 0;
  return { due, count: state.changes.length, detectedAt: due ? detectedAt : null };
}

export class PendingTracker {
  /** First time a change was seen since the baseline; cleared by a restart. */
  detectedAt: number | null = null;
  private startSha: string | null = null;
  private last: PendingState = { changes: [], oldestAt: null };
  private lastRunAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: PendingTrackerOptions) {}

  private get git(): GitRunner {
    return this.options.git ?? spawnGitRunner;
  }

  /** Record the commit of the running build. Failure leaves nothing to compare against. */
  async start(): Promise<void> {
    try {
      const result = await this.git(['rev-parse', 'HEAD'], { cwd: this.options.repoRoot });
      const sha = result.stdout.trim();
      this.startSha = result.exitCode === 0 && sha ? sha : null;
    } catch {
      this.startSha = null;
    }
    if (this.startSha !== null) this.saveBaseline(this.startSha);
  }

  /** Take a known baseline commit without asking git (a process that did not start the build). */
  startFrom(sha: string): void {
    this.startSha = sha;
  }

  private saveBaseline(sha: string): void {
    const path = this.options.baselinePath;
    if (!path) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ sha })}\n`);
    } catch {
      // The sign works without the file; only `genesis check` reads it.
    }
  }

  /** The restart script reported a successful start: take a new baseline and forget the old detection. */
  async markRestarted(): Promise<void> {
    this.last = { changes: [], oldestAt: null };
    this.detectedAt = null;
    this.lastRunAt = Number.NEGATIVE_INFINITY;
    await this.start();
  }

  /** The changes on main since the running build; never throws. */
  async refresh(): Promise<PendingState> {
    const now = (this.options.now ?? Date.now)();
    if (this.startSha === null || now - this.lastRunAt < (this.options.minIntervalMs ?? 0)) return this.last;
    this.lastRunAt = now;
    try {
      const result = await this.git(
        ['log', `${this.startSha}..${this.options.branch ?? 'main'}`, '--format=%x01%H%x09%ct%x09%s', '--name-only'],
        { cwd: this.options.repoRoot },
      );
      this.last = result.exitCode === 0 ? this.parse(result.stdout) : { changes: [], oldestAt: null };
    } catch {
      this.last = { changes: [], oldestAt: null };
    }
    if (this.last.changes.length === 0) this.detectedAt = null;
    else this.detectedAt ??= now;
    return this.last;
  }

  private parse(stdout: string): PendingState {
    const changes: PendingChange[] = [];
    for (const block of stdout.split('\x01')) {
      const [head = '', ...rest] = block.split('\n');
      const [sha, ct, ...subjectParts] = head.split('\t');
      if (!sha || !ct) continue;
      const files = rest.map((l) => l.trim()).filter(Boolean);
      if (!classifyCommit(files)) continue;
      const ticket = ticketOf(subjectParts.join('\t'));
      const labels = ticket === null ? [] : this.options.labelsOf(ticket);
      changes.push({
        sha,
        ticket,
        urgency: isUrgent(labels) ? 'urgent' : 'routine',
        at: Number(ct) * 1000,
      });
    }
    const oldestAt = changes.length ? Math.min(...changes.map((c) => c.at)) : null;
    return { changes, oldestAt };
  }
}

/** The baseline commit saved by `PendingTracker.start()`, or null when missing or unreadable. */
export function readPendingBaseline(path: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { sha?: unknown };
    return typeof parsed.sha === 'string' && parsed.sha ? parsed.sha : null;
  } catch {
    return null;
  }
}
