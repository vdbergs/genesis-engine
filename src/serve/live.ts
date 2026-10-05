/**
 * Live inputs for the world snapshot: in-flight issues and open PRs from GitHub, and tokens
 * saved today from the Headroom proxy. Both are best effort: a failure yields empty data,
 * never a throw, and results are cached briefly so snapshot requests don't hammer either.
 */

import type { GitHubClient } from '../github/types.js';
import type { SnapshotDeps } from '../world/snapshot.js';

const CACHE_MS = 5_000;

/** Labels the issue runner sets while it works an issue, in the order they mean progress. */
const STAGE_LABELS: Array<['working' | 'review' | 'approved', string]> = [
  ['approved', 'genesis:approved'],
  ['review', 'genesis:review'],
  ['working', 'genesis:working'],
];

export interface LiveSourcesOptions {
  /** The repository the factory works on, e.g. `owner/repo`. */
  factoryId: string;
  github?: GitHubClient;
  /** Headroom proxy base URL; `/stats` is read from it. */
  headroomUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** What the snapshot needs from the outside world. */
export type LiveData = Pick<SnapshotDeps, 'activeIssues' | 'openPulls' | 'headroomTokensSavedToday' | 'proxyHealthy'>;

/** Reads GitHub and Headroom for the snapshot, caching each for a few seconds. */
export class LiveSources {
  private github: { at: number; issues: LiveData['activeIssues']; pulls: LiveData['openPulls'] } | null = null;
  private headroom: { at: number; tokens: number; healthy: boolean } | null = null;
  private baseline: { day: string; total: number } | null = null;
  private lastTotal = 0;

  constructor(private readonly options: LiveSourcesOptions) {}

  async read(): Promise<LiveData> {
    const [gh, hr] = await Promise.all([this.readGitHub(), this.readHeadroom()]);
    return {
      activeIssues: gh.issues,
      openPulls: gh.pulls,
      headroomTokensSavedToday: hr.tokens,
      proxyHealthy: hr.healthy,
    };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async readGitHub(): Promise<{ issues: LiveData['activeIssues']; pulls: LiveData['openPulls'] }> {
    const { github, factoryId } = this.options;
    if (!github) return { issues: [], pulls: {} };
    const now = this.now();
    if (this.github && now - this.github.at < CACHE_MS) return this.github;
    try {
      const [issues, pulls] = await Promise.all([github.listOpenIssues(), github.listOpenPullRequests()]);
      const active: LiveData['activeIssues'] = [];
      for (const issue of issues) {
        const stage = STAGE_LABELS.find(([, label]) => issue.labels.includes(label))?.[0];
        if (stage) active.push({ factory: factoryId, issue: issue.number, rungIndex: 0, roundsUsed: 0, stage });
      }
      this.github = {
        at: now,
        issues: active,
        pulls: { [factoryId]: pulls.map((p) => ({ number: p.number, title: p.title })) },
      };
    } catch {
      // Keep the last good data (or none) and retry after the cache window.
      this.github = { at: now, issues: this.github?.issues ?? [], pulls: this.github?.pulls ?? {} };
    }
    return this.github;
  }

  /**
   * `compression.total_tokens_removed` from Headroom's `/stats`. The proxy's counter spans its
   * uptime, so "today" is the growth since the first reading of the local day (the whole value
   * for the first day seen).
   */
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
      const body = (await res.json()) as { compression?: { total_tokens_removed?: unknown } };
      const total = body.compression?.total_tokens_removed;
      if (typeof total === 'number' && Number.isFinite(total)) {
        const day = new Date(now).toDateString();
        if (this.baseline && this.baseline.day !== day) this.baseline = { day, total: this.lastTotal };
        this.lastTotal = total;
        tokens = Math.max(0, total - (this.baseline?.total ?? 0));
        this.baseline ??= { day, total: 0 };
      }
    } catch {
      healthy = false;
    }
    this.headroom = { at: now, tokens, healthy };
    return this.headroom;
  }
}
