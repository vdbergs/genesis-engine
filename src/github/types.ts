/**
 * GitHub client interface for the Genesis Engine orchestrator (Phase 1).
 *
 * Everything above the orchestrator must be testable offline, so GitHub sits
 * behind this interface. See `fake.ts` for the in-memory test double and
 * `octokit.ts` for the real REST implementation.
 */

/** An open (or closed) GitHub issue. */
export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
}

/** A GitHub pull request. Numbers share the issue sequence, as on GitHub. */
export interface GitHubPullRequest {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: 'open' | 'closed';
  merged: boolean;
  labels: string[];
}

/** Combined CI status for a pull request. */
export type CheckState = 'pending' | 'success' | 'failure';

export interface PullRequestChecksStatus {
  state: CheckState;
  total: number;
  succeeded: number;
  failed: number;
  pending: number;
  /**
   * The PR conflicts with its base. GitHub runs no pull_request CI on a
   * conflicting PR, so its checks would stay pending forever.
   */
  conflicted?: boolean;
}

/** Merge strategies accepted by the GitHub merge endpoint. */
export type MergeMethod = 'merge' | 'squash' | 'rebase';

/** Options for opening a pull request. */
export interface OpenPullRequestOptions {
  title: string;
  head: string;
  base: string;
  body?: string;
}

/** Options for creating an issue. */
export interface CreateIssueOptions {
  title: string;
  body?: string;
  labels?: string[];
  /** The ticket comes from an alert, not planned work; the board keeps it out of the done list. */
  incident?: boolean;
}

/** Options for merging a pull request. */
export interface MergePullRequestOptions {
  mergeMethod?: MergeMethod;
}

/** Base class for typed GitHub API errors. Never carries the token. */
export class GitHubError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/** The requested issue, PR, label or endpoint does not exist (HTTP 404). */
export class GitHubNotFoundError extends GitHubError {
  constructor(message: string) {
    super(message, 404);
    this.name = 'GitHubNotFoundError';
  }
}

/** The request was rejected as invalid (HTTP 422), e.g. bad base/head. */
export class GitHubValidationError extends GitHubError {
  constructor(message: string) {
    super(message, 422);
    this.name = 'GitHubValidationError';
  }
}

/**
 * The API rate limit (or abuse limit) was hit: HTTP 403 with an
 * `x-ratelimit-remaining: 0` header, or HTTP 429.
 */
export class GitHubRateLimitError extends GitHubError {
  /** When the limit resets, from `x-ratelimit-reset` or `retry-after`. */
  readonly resetAt: Date;

  constructor(message: string, status: number, resetAt: Date) {
    super(message, status);
    this.name = 'GitHubRateLimitError';
    this.resetAt = resetAt;
  }
}

/**
 * Phase 1 GitHub surface used by the orchestrator: issues become work items,
 * pull requests carry the workers' diffs through checks to merge.
 */
export interface GitHubClient {
  /** List open issues, optionally filtered to issues carrying every label. */
  listOpenIssues(labels?: string[]): Promise<GitHubIssue[]>;

  /** List open pull requests. */
  listOpenPullRequests(): Promise<GitHubPullRequest[]>;

  /** Create an issue and return it. */
  createIssue(options: CreateIssueOptions): Promise<GitHubIssue>;

  /** Add labels to an issue or PR (GitHub shares the endpoint). Idempotent. */
  addLabels(issueNumber: number, labels: string[]): Promise<void>;

  /** Remove one label from an issue or PR. A no-op when absent. */
  removeLabel(issueNumber: number, label: string): Promise<void>;

  /** Comment on an issue or PR. */
  comment(issueOrPrNumber: number, body: string): Promise<void>;

  /** Open a pull request and return it. */
  openPullRequest(options: OpenPullRequestOptions): Promise<GitHubPullRequest>;

  /** Combined checks status for a pull request. */
  getPullRequestChecks(prNumber: number): Promise<PullRequestChecksStatus>;

  /** Merge an open pull request. */
  mergePullRequest(prNumber: number, options?: MergePullRequestOptions): Promise<void>;

  /** Close an open issue. */
  closeIssue(issueNumber: number): Promise<void>;

  /** Log text of the first failed check on a pull request, or '' when there is none. */
  getFailedCheckLog(prNumber: number): Promise<string>;

  /** Epoch ms of the most recent merged pull request, or null when none has merged. */
  getLastMergeTime(): Promise<number | null>;

  /** Merge the base branch into a pull request's branch. */
  updatePullRequestBranch(prNumber: number): Promise<void>;
}
