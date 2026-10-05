/**
 * Real `GitHubClient` over the GitHub REST API (the endpoints Octokit wraps),
 * using the global `fetch`. No Octokit dependency, so tests stub HTTP by
 * injecting a `fetchImpl` — no real GitHub calls in tests.
 *
 * The token comes only from the `GITHUB_TOKEN` environment variable (never
 * from config or code) and never appears in logs or error messages: errors
 * carry method, path and status only, with any token occurrence redacted.
 */
import {
  CheckState,
  CreateIssueOptions,
  GitHubClient,
  GitHubError,
  GitHubIssue,
  GitHubNotFoundError,
  GitHubPullRequest,
  GitHubRateLimitError,
  GitHubValidationError,
  MergePullRequestOptions,
  OpenPullRequestOptions,
  PullRequestChecksStatus,
} from './types.js';

export interface OctokitGitHubClientOptions {
  owner: string;
  repo: string;
  /** Defaults to `process.env.GITHUB_TOKEN`. Explicit for tests. */
  token?: string;
  /** Defaults to `https://api.github.com`. Injectable for tests. */
  baseUrl?: string;
  /** Defaults to the global `fetch`. Stubbed in tests; no real HTTP. */
  fetchImpl?: typeof fetch;
}

interface RestIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
}

interface RestPull {
  number: number;
  title: string;
  body: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  state: string;
  merged: boolean;
  merged_at?: string | null;
  /** null while GitHub is still computing it; false when the PR conflicts with its base. */
  mergeable?: boolean | null;
  labels: Array<{ name: string } | string>;
}

interface RestCheckRun {
  id?: number;
  status: string;
  conclusion: string | null;
}

const API_VERSION = '2022-11-28';

/** Pages of closed PRs read when looking for the last merge. */
const MERGE_LOOKUP_PAGES = 5;

export class OctokitGitHubClient implements GitHubClient {
  private readonly owner: string;
  private readonly repo: string;
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OctokitGitHubClientOptions) {
    const token = options.token ?? process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error('GitHub token is missing: set the GITHUB_TOKEN environment variable.');
    }
    this.owner = options.owner;
    this.repo = options.repo;
    this.token = token;
    this.baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async listOpenIssues(labels: string[] = []): Promise<GitHubIssue[]> {
    const all: RestIssue[] = [];
    let page = 1;
    for (;;) {
      const query = new URLSearchParams({ state: 'open', per_page: '100', page: String(page) });
      if (labels.length > 0) query.set('labels', labels.join(','));
      const items = await this.request<RestIssue[]>(
        'GET',
        `/repos/${this.owner}/${this.repo}/issues?${query.toString()}`,
      );
      all.push(...items);
      // Last page: GitHub returns fewer than per_page items.
      if (items.length < 100) break;
      page += 1;
    }
    // The issues endpoint also returns pull requests; Phase 1 lists issues.
    return all
      .filter((item) => item.pull_request === undefined)
      .map((item) => this.toIssue(item));
  }

  async addLabels(issueNumber: number, labels: string[]): Promise<void> {
    await this.request('POST', `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/labels`, {
      labels,
    });
  }

  async removeLabel(issueNumber: number, label: string): Promise<void> {
    try {
      await this.request(
        'DELETE',
        `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/labels/${encodeURIComponent(label)}`,
      );
    } catch (error) {
      // A 404 means either the label is not on the issue (a no-op, matching
      // the fake) or the issue/PR itself does not exist (a NotFound, also
      // matching the fake). Disambiguate with a read: a missing target
      // rethrows, an existing target with an absent label resolves.
      if (!(error instanceof GitHubNotFoundError)) throw error;
      await this.request('GET', `/repos/${this.owner}/${this.repo}/issues/${issueNumber}`);
      return;
    }
  }

  async comment(issueOrPrNumber: number, body: string): Promise<void> {
    await this.request(
      'POST',
      `/repos/${this.owner}/${this.repo}/issues/${issueOrPrNumber}/comments`,
      { body },
    );
  }

  async createIssue(options: CreateIssueOptions): Promise<GitHubIssue> {
    const issue = await this.request<RestIssue>('POST', `/repos/${this.owner}/${this.repo}/issues`, {
      title: options.title,
      body: options.body ?? '',
      labels: options.labels ?? [],
    });
    return this.toIssue(issue);
  }

  async openPullRequest(options: OpenPullRequestOptions): Promise<GitHubPullRequest> {
    const pull = await this.request<RestPull>('POST', `/repos/${this.owner}/${this.repo}/pulls`, {
      title: options.title,
      head: options.head,
      base: options.base,
      body: options.body ?? '',
    });
    return this.toPull(pull);
  }

  async getPullRequestChecks(prNumber: number): Promise<PullRequestChecksStatus> {
    const pull = await this.request<RestPull>(
      'GET',
      `/repos/${this.owner}/${this.repo}/pulls/${prNumber}`,
    );
    const status = await this.checksForSha(pull.head.sha);
    return pull.mergeable === false ? { ...status, conflicted: true } : status;
  }

  private async checksForSha(sha: string): Promise<PullRequestChecksStatus> {
    // Paginate check-runs (default page size is 30): a partial first page
    // must never report success while a failing run hides on a later page.
    const collected: RestCheckRun[] = [];
    let expected: number | null = null;
    let page = 1;
    for (;;) {
      const query = new URLSearchParams({ per_page: '100', page: String(page) });
      const payload = await this.request<{ total_count?: number; check_runs: RestCheckRun[] }>(
        'GET',
        `/repos/${this.owner}/${this.repo}/commits/${sha}/check-runs?${query.toString()}`,
      );
      const runs = payload.check_runs ?? [];
      if (expected === null) {
        expected =
          typeof payload.total_count === 'number' ? payload.total_count : runs.length;
      }
      collected.push(...runs);
      if (collected.length >= (expected ?? 0)) break;
      // Empty page before reaching total_count: stop instead of looping forever.
      if (runs.length === 0) break;
      page += 1;
    }
    const total = expected ?? collected.length;
    if (collected.length < total) {
      // Truncated list: never report success from a partial page. A failure
      // already seen still reports failure; otherwise stay pending and count
      // the unseen runs as pending so `total` matches the server's count.
      const partial = summarizeChecks(collected);
      if (partial.failed > 0) {
        return {
          state: 'failure',
          total,
          succeeded: partial.succeeded,
          failed: partial.failed,
          pending: partial.pending + (total - collected.length),
        };
      }
      return {
        state: 'pending',
        total,
        succeeded: partial.succeeded,
        failed: partial.failed,
        pending: partial.pending + (total - collected.length),
      };
    }
    const summary = summarizeChecks(collected);
    return { ...summary, total };
  }

  async mergePullRequest(prNumber: number, options: MergePullRequestOptions = {}): Promise<void> {
    await this.request('PUT', `/repos/${this.owner}/${this.repo}/pulls/${prNumber}/merge`, {
      merge_method: options.mergeMethod ?? 'merge',
    });
  }

  async closeIssue(issueNumber: number): Promise<void> {
    await this.request('PATCH', `/repos/${this.owner}/${this.repo}/issues/${issueNumber}`, {
      state: 'closed',
    });
  }

  async listOpenPullRequests(): Promise<GitHubPullRequest[]> {
    const all: RestPull[] = [];
    for (let page = 1; ; page++) {
      const pulls = await this.request<RestPull[]>(
        'GET',
        `/repos/${this.owner}/${this.repo}/pulls?state=open&per_page=100&page=${page}`,
      );
      all.push(...pulls);
      if (pulls.length < 100) break;
    }
    // The list endpoint omits `merged`; an open PR is not merged.
    return all.map((pull) => ({ ...this.toPull(pull), merged: false }));
  }

  async getFailedCheckLog(prNumber: number): Promise<string> {
    const pull = await this.request<RestPull>(
      'GET',
      `/repos/${this.owner}/${this.repo}/pulls/${prNumber}`,
    );
    const payload = await this.request<{ check_runs: RestCheckRun[] }>(
      'GET',
      `/repos/${this.owner}/${this.repo}/commits/${pull.head.sha}/check-runs?per_page=100`,
    );
    const failed = payload.check_runs.find(
      (run) =>
        run.status === 'completed' &&
        run.conclusion !== null &&
        !['success', 'skipped', 'neutral'].includes(run.conclusion),
    );
    if (failed?.id === undefined) return '';
    try {
      // The job log endpoint answers with a redirect to the log text.
      return await this.requestText(`/repos/${this.owner}/${this.repo}/actions/jobs/${failed.id}/logs`);
    } catch (error) {
      if (error instanceof GitHubNotFoundError) return '';
      throw error;
    }
  }

  async getLastMergeTime(): Promise<number | null> {
    // Closed PRs come most recently updated first; page on until one was merged,
    // so a run of closed-unmerged PRs does not read as "nothing merged".
    for (let page = 1; page <= MERGE_LOOKUP_PAGES; page++) {
      const pulls = await this.request<RestPull[]>(
        'GET',
        `/repos/${this.owner}/${this.repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`,
      );
      const times = pulls.flatMap((pull) => (pull.merged_at ? [Date.parse(pull.merged_at)] : []));
      if (times.length > 0) return Math.max(...times);
      if (pulls.length < 100) break;
    }
    return null;
  }

  async updatePullRequestBranch(prNumber: number): Promise<void> {
    await this.request('PUT', `/repos/${this.owner}/${this.repo}/pulls/${prNumber}/update-branch`, {});
  }

  private async requestText(path: string): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': API_VERSION,
          'User-Agent': 'genesis-engine',
        },
      });
    } catch (error) {
      throw new GitHubError(this.sanitize(`GET ${path} failed: ${messageOf(error)}`), 0);
    }
    if (response.ok) return response.text();
    throw await this.toTypedError('GET', path, response);
  }

  private toIssue(item: RestIssue): GitHubIssue {
    return {
      number: item.number,
      title: item.title,
      body: item.body ?? '',
      labels: item.labels.map((label) => (typeof label === 'string' ? label : label.name)),
      state: item.state === 'closed' ? 'closed' : 'open',
    };
  }

  private toPull(pull: RestPull): GitHubPullRequest {
    return {
      number: pull.number,
      title: pull.title,
      body: pull.body ?? '',
      head: pull.head.ref,
      base: pull.base.ref,
      state: pull.state === 'closed' ? 'closed' : 'open',
      merged: pull.merged,
      labels: pull.labels.map((label) => (typeof label === 'string' ? label : label.name)),
    };
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': 'genesis-engine',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new GitHubError(this.sanitize(`${method} ${path} failed: ${messageOf(error)}`), 0);
    }
    if (response.ok) {
      if (response.status === 204) return undefined as T;
      const text = await response.text();
      if (text === '') return undefined as T;
      return JSON.parse(text) as T;
    }
    throw await this.toTypedError(method, path, response);
  }

  private async toTypedError(
    method: string,
    path: string,
    response: Response,
  ): Promise<GitHubError> {
    const status = response.status;
    const detail = await safeErrorDetail(response);
    const message = this.sanitize(`${method} ${path} failed with status ${status}: ${detail}`);

    if (status === 404) return new GitHubNotFoundError(message);
    if (status === 422 || status === 405) return new GitHubValidationError(message);
    if (isRateLimited(response, detail)) {
      return new GitHubRateLimitError(message, status, parseResetAt(response));
    }
    return new GitHubError(message, status);
  }

  /**
   * Redact any occurrence of the token so it can never leak into logs or
   * error messages, even if a server echoes part of the request back.
   */
  private sanitize(message: string): string {
    if (this.token !== '' && message.includes(this.token)) {
      return message.split(this.token).join('[redacted]');
    }
    return message;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function safeErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (text === '') return response.statusText || 'request failed';
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      return typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : text;
    } catch {
      return text;
    }
  } catch {
    return response.statusText || 'request failed';
  }
}

/** 429, or 403 carrying the rate-limit headers / message. */
function isRateLimited(response: Response, detail: string): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (response.headers.get('x-ratelimit-remaining') === '0') return true;
  return /rate limit|abuse/i.test(detail);
}

/** Prefer `x-ratelimit-reset` (epoch seconds), then `retry-after`. */
function parseResetAt(response: Response): Date {
  const reset = response.headers.get('x-ratelimit-reset');
  if (reset) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds)) return new Date(epochSeconds * 1000);
  }
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return new Date(Date.now() + seconds * 1000);
  }
  return new Date(Date.now() + 60_000);
}

function summarizeChecks(runs: RestCheckRun[]): PullRequestChecksStatus {
  let succeeded = 0;
  let failed = 0;
  let pending = 0;
  for (const run of runs) {
    if (run.status !== 'completed' || run.conclusion === null) {
      pending += 1;
    } else if (run.conclusion === 'success' || run.conclusion === 'skipped') {
      succeeded += 1;
    } else {
      failed += 1;
    }
  }
  let state: CheckState = 'success';
  if (failed > 0) state = 'failure';
  else if (pending > 0 || runs.length === 0) state = 'pending';
  return { state, total: runs.length, succeeded, failed, pending };
}
