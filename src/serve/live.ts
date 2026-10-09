/**
 * Live inputs for the world snapshot: in-flight issues and open PRs from GitHub, and tokens
 * saved today from the Headroom proxy. Both are best effort: a failure yields empty data,
 * never a throw, and results are cached briefly so snapshot requests don't hammer either.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import type { GitHubClient } from '../github/types.js';
import type { SnapshotDeps } from '../world/snapshot.js';

const CACHE_MS = 5_000;

/** Labels the issue runner sets while it works an issue, in the order they mean progress. */
const STAGE_LABELS: Array<['working' | 'review' | 'approved', string]> = [
  ['approved', 'genesis:approved'],
  ['review', 'genesis:qa'],
  ['review', 'genesis:critic'],
  ['review', 'genesis:review'],
  ['working', 'genesis:working'],
  ['working', 'genesis:plan-review'],
  ['working', 'genesis:planning'],
];

export interface LiveSourcesOptions {
  /** The repository the factory works on, e.g. `owner/repo`. */
  factoryId: string;
  github?: GitHubClient;
  /** Headroom proxy base URL; `/stats` is read from it. */
  headroomUrl?: string;
  fetchImpl?: typeof fetch;
  /** Where today's tokens-saved tally is kept across server restarts (JSON). */
  savingsFile?: string;
  now?: () => number;
}

/** Tokens saved today: `carried` (from before a proxy restart) plus the counter's growth `last - start`. */
interface SavingsTally {
  day: string;
  start: number;
  carried: number;
  last: number;
}

/** What the snapshot needs from the outside world. */
export type LiveData = Pick<
  SnapshotDeps,
  'activeIssues' | 'openPulls' | 'needsYouIssues' | 'issueTitles' | 'headroomTokensSavedToday' | 'proxyHealthy' | 'warehouse' | 'rescueIssues'
>;

/** Label on issues waiting for the owner, and the label that parks one (dismissed). */
export const NEEDS_YOU_LABEL = 'needs-you';
export const PARKED_LABEL = 'genesis:parked';

/** Reads GitHub and Headroom for the snapshot, caching each for a few seconds. */
export class LiveSources {
  private github: {
    at: number;
    issues: LiveData['activeIssues'];
    pulls: LiveData['openPulls'];
    needsYou: LiveData['needsYouIssues'];
  } | null = null;
  private headroom: { at: number; tokens: number; healthy: boolean } | null = null;
  private tally: SavingsTally | null = null;
  /** Titles of every issue seen open; kept after an issue closes so past events still read well. */
  private readonly titles: Record<string, string> = {};

  constructor(private readonly options: LiveSourcesOptions) {}

  async read(): Promise<LiveData> {
    const [gh, hr] = await Promise.all([this.readGitHub(), this.readHeadroom()]);
    return {
      activeIssues: gh.issues,
      openPulls: gh.pulls,
      needsYouIssues: gh.needsYou,
      issueTitles: { ...this.titles },
      headroomTokensSavedToday: hr.tokens,
      proxyHealthy: hr.healthy,
    };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async readGitHub(): Promise<NonNullable<LiveSources['github']>> {
    const { github, factoryId } = this.options;
    if (!github) return { at: 0, issues: [], pulls: {}, needsYou: {} };
    const now = this.now();
    if (this.github && now - this.github.at < CACHE_MS) return this.github;
    try {
      const [issues, pulls] = await Promise.all([github.listOpenIssues(), github.listOpenPullRequests()]);
      const active: LiveData['activeIssues'] = [];
      for (const issue of issues) {
        const stage = STAGE_LABELS.find(([, label]) => issue.labels.includes(label))?.[0];
        if (stage) active.push({ factory: factoryId, issue: issue.number, stage });
      }
      for (const issue of issues) this.titles[String(issue.number)] = issue.title;
      const needsYou = issues
        .filter((issue) => issue.labels.includes(NEEDS_YOU_LABEL) && !issue.labels.includes(PARKED_LABEL))
        .map((issue) => issue.number);
      this.github = {
        at: now,
        issues: active,
        pulls: { [factoryId]: pulls.map((p) => ({ number: p.number, title: p.title })) },
        needsYou: { [factoryId]: needsYou },
      };
    } catch {
      // Keep the last good data (or none) and retry after the cache window.
      this.github = {
        at: now,
        issues: this.github?.issues ?? [],
        pulls: this.github?.pulls ?? {},
        needsYou: this.github?.needsYou ?? {},
      };
    }
    return this.github;
  }

  /** `compression.total_tokens_removed` from Headroom's `/stats`, as today's share (`savedToday`). */
  private async readHeadroom(): Promise<{ tokens: number; healthy: boolean }> {
    const { headroomUrl, fetchImpl = fetch } = this.options;
    if (!headroomUrl) return { tokens: 0, healthy: true };
    const now = this.now();
    if (this.headroom && now - this.headroom.at < CACHE_MS) return this.headroom;
    let healthy = true;
    let tokens = this.headroom?.tokens ?? 0;
    try {
      const res = await fetchImpl(`${headroomUrl.replace(/\/+$/, '')}/stats`, { signal: AbortSignal.timeout(2_000) });
      if (!res.ok) throw new Error(`stats ${res.status}`);
      // Headroom 0.39 reports it under `summary.compression`; older builds at the top level.
      const body = (await res.json()) as {
        summary?: { compression?: { total_tokens_removed?: unknown } };
        compression?: { total_tokens_removed?: unknown };
      };
      const total = body.summary?.compression?.total_tokens_removed ?? body.compression?.total_tokens_removed;
      if (typeof total === 'number' && Number.isFinite(total)) tokens = this.savedToday(total, now);
    } catch {
      healthy = false;
    }
    this.headroom = { at: now, tokens, healthy };
    return this.headroom;
  }

  /**
   * Today's share of the proxy's uptime counter. The day's baseline is the last reading of the
   * day before (or, the first time ever, this reading: earlier savings can't be told apart).
   * A drop means the proxy restarted: what it saved earlier today is carried and its new count
   * added. The tally is kept in `savingsFile`, when given, so a server restart keeps it.
   */
  private savedToday(total: number, now: number): number {
    const day = new Date(now).toDateString();
    const tally = this.loadTally();
    if (!tally) {
      this.tally = { day, start: total, carried: 0, last: total };
    } else if (tally.day !== day) {
      this.tally = { day, start: total < tally.last ? 0 : tally.last, carried: 0, last: total };
    } else if (total < tally.last) {
      this.tally = { day, start: 0, carried: tally.carried + tally.last - tally.start, last: total };
    } else {
      this.tally = { ...tally, last: total };
    }
    this.saveTally();
    return this.tally.carried + this.tally.last - this.tally.start;
  }

  private loadTally(): SavingsTally | null {
    if (this.tally || !this.options.savingsFile) return this.tally;
    try {
      const { day, start, carried, last } = JSON.parse(readFileSync(this.options.savingsFile, 'utf8')) as SavingsTally;
      if (typeof day === 'string' && [start, carried, last].every((n) => typeof n === 'number' && Number.isFinite(n))) {
        this.tally = { day, start, carried, last };
      }
    } catch {
      // Missing or unreadable: start a fresh tally.
    }
    return this.tally;
  }

  private saveTally(): void {
    if (!this.options.savingsFile || !this.tally) return;
    try {
      writeFileSync(this.options.savingsFile, JSON.stringify(this.tally), 'utf8');
    } catch (error) {
      console.error('Could not save the Headroom savings tally:', error);
    }
  }
}
