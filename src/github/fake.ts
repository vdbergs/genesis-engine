/**
 * In-memory `GitHubClient` for other modules' tests. Keeps issues, PRs,
 * comments and labels as plain state; no network, no token.
 */
import {
  CreateIssueOptions,
  GitHubClient,
  GitHubIssue,
  GitHubNotFoundError,
  GitHubPullRequest,
  GitHubValidationError,
  MergePullRequestOptions,
  OpenPullRequestOptions,
  PullRequestChecksStatus,
} from './types.js';

/** Seed data for {@link FakeGitHub}. Numbers are assigned from 1 in order. */
export interface FakeGitHubSeed {
  issues?: Array<{ title: string; body?: string; labels?: string[] }>;
  pulls?: Array<{
    title: string;
    body?: string;
    head: string;
    base: string;
    labels?: string[];
  }>;
}

export class FakeGitHub implements GitHubClient {
  private nextNumber = 1;
  private readonly issues = new Map<number, GitHubIssue>();
  private readonly pulls = new Map<number, GitHubPullRequest>();
  private readonly comments = new Map<number, string[]>();
  private readonly checks = new Map<number, PullRequestChecksStatus>();
  private readonly checkLogs = new Map<number, string>();
  private readonly updatedBranches: number[] = [];
  private lastMergeAt: number | null = null;

  constructor(seed: FakeGitHubSeed = {}) {
    for (const issue of seed.issues ?? []) {
      const number = this.nextNumber++;
      this.issues.set(number, {
        number,
        title: issue.title,
        body: issue.body ?? '',
        labels: [...(issue.labels ?? [])],
        state: 'open',
      });
    }
    for (const pull of seed.pulls ?? []) {
      const number = this.nextNumber++;
      this.pulls.set(number, {
        number,
        title: pull.title,
        body: pull.body ?? '',
        head: pull.head,
        base: pull.base,
        state: 'open',
        merged: false,
        labels: [...(pull.labels ?? [])],
      });
    }
  }

  async listOpenIssues(labels: string[] = []): Promise<GitHubIssue[]> {
    const result: GitHubIssue[] = [];
    for (const issue of this.issues.values()) {
      if (issue.state !== 'open') continue;
      if (labels.every((label) => issue.labels.includes(label))) {
        result.push({ ...issue, labels: [...issue.labels] });
      }
    }
    return result;
  }

  async listOpenPullRequests(): Promise<GitHubPullRequest[]> {
    return [...this.pulls.values()]
      .filter((pull) => pull.state === 'open')
      .map((pull) => ({ ...pull, labels: [...pull.labels] }));
  }

  async addLabels(issueNumber: number, labels: string[]): Promise<void> {
    const target = this.findTarget(issueNumber);
    for (const label of labels) {
      if (!target.labels.includes(label)) target.labels.push(label);
    }
  }

  async removeLabel(issueNumber: number, label: string): Promise<void> {
    const target = this.findTarget(issueNumber);
    target.labels = target.labels.filter((existing) => existing !== label);
  }

  async comment(issueOrPrNumber: number, body: string): Promise<void> {
    this.findTarget(issueOrPrNumber);
    const existing = this.comments.get(issueOrPrNumber) ?? [];
    existing.push(body);
    this.comments.set(issueOrPrNumber, existing);
  }

  async createIssue(options: CreateIssueOptions): Promise<GitHubIssue> {
    if (options.title.trim() === '') {
      throw new GitHubValidationError('Issue title must not be empty.');
    }
    const number = this.nextNumber++;
    const issue: GitHubIssue = {
      number,
      title: options.title,
      body: options.body ?? '',
      labels: [...(options.labels ?? [])],
      state: 'open',
    };
    this.issues.set(number, issue);
    return { ...issue, labels: [...issue.labels] };
  }

  async openPullRequest(options: OpenPullRequestOptions): Promise<GitHubPullRequest> {
    if (options.title.trim() === '') {
      throw new GitHubValidationError('Pull request title must not be empty.');
    }
    if (options.head.trim() === '' || options.base.trim() === '') {
      throw new GitHubValidationError('Pull request head and base must not be empty.');
    }
    const number = this.nextNumber++;
    const pull: GitHubPullRequest = {
      number,
      title: options.title,
      body: options.body ?? '',
      head: options.head,
      base: options.base,
      state: 'open',
      merged: false,
      labels: [],
    };
    this.pulls.set(number, pull);
    return { ...pull, labels: [...pull.labels] };
  }

  async getPullRequestChecks(prNumber: number): Promise<PullRequestChecksStatus> {
    this.requirePull(prNumber);
    const status = this.checks.get(prNumber);
    if (!status) {
      return { state: 'pending', total: 0, succeeded: 0, failed: 0, pending: 0 };
    }
    return { ...status };
  }

  async mergePullRequest(prNumber: number, options: MergePullRequestOptions = {}): Promise<void> {
    const pull = this.requirePull(prNumber);
    if (pull.state !== 'open') {
      throw new GitHubValidationError(`Pull request #${prNumber} is already closed.`);
    }
    if (pull.merged) {
      throw new GitHubValidationError(`Pull request #${prNumber} is already merged.`);
    }
    void options.mergeMethod;
    pull.merged = true;
    pull.state = 'closed';
  }

  async closeIssue(issueNumber: number): Promise<void> {
    const issue = this.issues.get(issueNumber);
    if (!issue) {
      throw new GitHubNotFoundError(`Issue #${issueNumber} does not exist.`);
    }
    issue.state = 'closed';
  }

  async listOpenPullRequests(): Promise<GitHubPullRequest[]> {
    return [...this.pulls.values()]
      .filter((pull) => pull.state === 'open')
      .map((pull) => ({ ...pull, labels: [...pull.labels] }));
  }

  async getFailedCheckLog(prNumber: number): Promise<string> {
    this.requirePull(prNumber);
    return this.checkLogs.get(prNumber) ?? '';
  }

  async getLastMergeTime(): Promise<number | null> {
    return this.lastMergeAt;
  }

  async updatePullRequestBranch(prNumber: number): Promise<void> {
    this.requirePull(prNumber);
    this.updatedBranches.push(prNumber);
  }

  /** Test helper: set the log text of a PR's failed check. */
  setFailedCheckLog(prNumber: number, log: string): void {
    this.requirePull(prNumber);
    this.checkLogs.set(prNumber, log);
  }

  /** Test helper: set when the last PR merged. */
  setLastMergeTime(at: number | null): void {
    this.lastMergeAt = at;
  }

  /** Test helper: PR numbers whose branch was updated from the base. */
  getUpdatedBranches(): number[] {
    return [...this.updatedBranches];
  }

  /**
   * Test helper: set the checks status the fake reports for a PR.
   * Not part of the `GitHubClient` interface.
   */
  setPullRequestChecks(prNumber: number, status: PullRequestChecksStatus): void {
    this.requirePull(prNumber);
    this.checks.set(prNumber, { ...status });
  }

  /** Test helper: read the comments recorded for an issue or PR. */
  getComments(issueOrPrNumber: number): string[] {
    this.findTarget(issueOrPrNumber);
    return [...(this.comments.get(issueOrPrNumber) ?? [])];
  }

  /** Test helper: read an issue, including closed ones. */
  getIssue(issueNumber: number): GitHubIssue {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new GitHubNotFoundError(`Issue #${issueNumber} does not exist.`);
    return { ...issue, labels: [...issue.labels] };
  }

  /** Test helper: read a PR, including closed/merged ones. */
  getPullRequest(prNumber: number): GitHubPullRequest {
    const pull = this.requirePull(prNumber);
    return { ...pull, labels: [...pull.labels] };
  }

  private findTarget(number: number): GitHubIssue | GitHubPullRequest {
    const issue = this.issues.get(number);
    if (issue) return issue;
    return this.requirePull(number);
  }

  private requirePull(prNumber: number): GitHubPullRequest {
    const pull = this.pulls.get(prNumber);
    if (!pull) {
      const issue = this.issues.get(prNumber);
      if (issue) {
        throw new GitHubValidationError(`#${prNumber} is an issue, not a pull request.`);
      }
      throw new GitHubNotFoundError(`Pull request #${prNumber} does not exist.`);
    }
    return pull;
  }
}
