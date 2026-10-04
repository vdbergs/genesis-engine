import { afterEach, describe, expect, it, vi } from 'vitest';
import { OctokitGitHubClient } from './octokit.js';
import {
  GitHubError,
  GitHubNotFoundError,
  GitHubRateLimitError,
  GitHubValidationError,
} from './types.js';

const TOKEN = 'test-token-abc123';

interface SeenRequest {
  url: string;
  method: string;
  body: unknown;
  auth: string | null;
}

/** Queue of stubbed responses; every test injects its own `fetchImpl`, so no real HTTP happens. */
function stubFetch(responses: Response[]): { fetchImpl: typeof fetch; seen: SeenRequest[] } {
  const seen: SeenRequest[] = [];
  const queue = [...responses];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = new Headers(init?.headers);
    seen.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      auth: headers.get('authorization'),
    });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected request to ${url}`);
    return next;
  }) as typeof fetch;
  return { fetchImpl, seen };
}

function jsonResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function clientFor(responses: Response[]): { client: OctokitGitHubClient; seen: SeenRequest[] } {
  const { fetchImpl, seen } = stubFetch(responses);
  const client = new OctokitGitHubClient({ owner: 'o', repo: 'r', token: TOKEN, fetchImpl });
  return { client, seen };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OctokitGitHubClient', () => {
  it('takes the token only from GITHUB_TOKEN and refuses to start without it', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    expect(() => new OctokitGitHubClient({ owner: 'o', repo: 'r', token: '' })).toThrow(
      /GITHUB_TOKEN/,
    );
    expect(() => new OctokitGitHubClient({ owner: 'o', repo: 'r' })).toThrow(/GITHUB_TOKEN/);

    vi.stubEnv('GITHUB_TOKEN', 'env-token');
    const { fetchImpl, seen } = stubFetch([jsonResponse([])]);
    const fromEnv = new OctokitGitHubClient({ owner: 'o', repo: 'r', fetchImpl });
    await fromEnv.listOpenIssues();
    expect(seen[0]?.auth).toBe('Bearer env-token');
  });

  it('sends the token as a bearer header', async () => {
    const { client, seen } = clientFor([jsonResponse([])]);
    await client.listOpenIssues();
    expect(seen[0]?.auth).toBe(`Bearer ${TOKEN}`);
  });

  it('lists open issues, skipping pull requests, and passes labels', async () => {
    const { client, seen } = clientFor([
      jsonResponse([
        { number: 1, title: 'bug', body: 'b', state: 'open', labels: [{ name: 'bug' }] },
        { number: 2, title: 'a pr', body: '', state: 'open', labels: [], pull_request: {} },
      ]),
    ]);

    const issues = await client.listOpenIssues(['bug', 'phase-1']);

    expect(issues).toEqual([
      { number: 1, title: 'bug', body: 'b', labels: ['bug'], state: 'open' },
    ]);
    expect(seen[0]?.url).toContain('state=open');
    expect(seen[0]?.url).toContain('labels=bug%2Cphase-1');
  });

  it('maps 404 to GitHubNotFoundError', async () => {
    const { client } = clientFor([jsonResponse({ message: 'Not Found' }, 404)]);
    await expect(client.listOpenIssues()).rejects.toBeInstanceOf(GitHubNotFoundError);
  });

  it('adds labels and comments', async () => {
    const { client, seen } = clientFor([jsonResponse({}), jsonResponse({})]);

    await client.addLabels(3, ['bug']);
    await client.comment(3, 'hello');

    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: expect.stringContaining('/issues/3/labels') as string,
    });
    expect(seen[0]?.body).toEqual({ labels: ['bug'] });
    expect(seen[1]).toMatchObject({
      method: 'POST',
      url: expect.stringContaining('/issues/3/comments') as string,
    });
    expect(seen[1]?.body).toEqual({ body: 'hello' });
  });

  it('treats removing an absent label as a no-op', async () => {
    const { client, seen } = clientFor([jsonResponse({ message: 'Not Found' }, 404)]);
    await expect(client.removeLabel(3, 'bug')).resolves.toBeUndefined();
    expect(seen[0]?.method).toBe('DELETE');
  });

  it('opens a pull request', async () => {
    const { client, seen } = clientFor([
      jsonResponse({
        number: 7,
        title: 'Add thing',
        body: '',
        head: { ref: 'feat', sha: 'abc' },
        base: { ref: 'main' },
        state: 'open',
        merged: false,
        labels: [],
      }),
    ]);

    const pull = await client.openPullRequest({ title: 'Add thing', head: 'feat', base: 'main' });

    expect(pull).toMatchObject({ number: 7, head: 'feat', base: 'main', merged: false });
    expect(seen[0]?.body).toEqual({ title: 'Add thing', head: 'feat', base: 'main', body: '' });
  });

  it('maps 422 to GitHubValidationError', async () => {
    const { client } = clientFor([jsonResponse({ message: 'Validation Failed' }, 422)]);
    await expect(
      client.openPullRequest({ title: 't', head: 'bad', base: 'main' }),
    ).rejects.toBeInstanceOf(GitHubValidationError);
  });

  it('summarizes check runs for a PR', async () => {
    const { client, seen } = clientFor([
      jsonResponse({
        number: 7,
        title: 't',
        body: '',
        head: { ref: 'feat', sha: 'deadbeef' },
        base: { ref: 'main' },
        state: 'open',
        merged: false,
        labels: [],
      }),
      jsonResponse({
        check_runs: [
          { status: 'completed', conclusion: 'success' },
          { status: 'completed', conclusion: 'failure' },
          { status: 'in_progress', conclusion: null },
        ],
      }),
    ]);

    const checks = await client.getPullRequestChecks(7);

    expect(checks).toEqual({ state: 'failure', total: 3, succeeded: 1, failed: 1, pending: 1 });
    expect(seen[1]?.url).toContain('/commits/deadbeef/check-runs');
  });

  it('reports success when every check passes', async () => {
    const { client } = clientFor([
      jsonResponse({
        number: 7,
        title: 't',
        body: '',
        head: { ref: 'feat', sha: 'sha1' },
        base: { ref: 'main' },
        state: 'open',
        merged: false,
        labels: [],
      }),
      jsonResponse({ check_runs: [{ status: 'completed', conclusion: 'success' }] }),
    ]);

    await expect(client.getPullRequestChecks(7)).resolves.toMatchObject({ state: 'success' });
  });

  it('merges with the requested method and closes issues', async () => {
    const { client, seen } = clientFor([
      jsonResponse({ merged: true }),
      new Response(null, { status: 200 }),
    ]);

    await client.mergePullRequest(7, { mergeMethod: 'squash' });
    await client.closeIssue(1);

    expect(seen[0]).toMatchObject({
      method: 'PUT',
      url: expect.stringContaining('/pulls/7/merge') as string,
    });
    expect(seen[0]?.body).toEqual({ merge_method: 'squash' });
    expect(seen[1]).toMatchObject({
      method: 'PATCH',
      url: expect.stringContaining('/issues/1') as string,
    });
    expect(seen[1]?.body).toEqual({ state: 'closed' });
  });

  it('maps a 403 rate-limit response with its reset time', async () => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 120;
    const { client } = clientFor([
      jsonResponse({ message: 'API rate limit exceeded' }, 403, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(resetEpoch),
      }),
    ]);

    const error = await client.listOpenIssues().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitHubRateLimitError);
    expect((error as GitHubRateLimitError).resetAt.getTime()).toBe(resetEpoch * 1000);
  });

  it('maps a 429 response using retry-after', async () => {
    const before = Date.now();
    const { client } = clientFor([
      jsonResponse({ message: 'Too many requests' }, 429, { 'retry-after': '30' }),
    ]);

    const error = await client.listOpenIssues().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitHubRateLimitError);
    const resetAt = (error as GitHubRateLimitError).resetAt.getTime();
    expect(resetAt).toBeGreaterThanOrEqual(before + 29_000);
    expect(resetAt).toBeLessThanOrEqual(Date.now() + 31_000);
  });

  it('wraps other failures without leaking the token', async () => {
    // Even if a server echoed the request back, the token must be redacted.
    const { client } = clientFor([jsonResponse({ message: `bad request for ${TOKEN}` }, 500)]);

    const error = await client.listOpenIssues().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitHubError);
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).toContain('[redacted]');
  });

  it('wraps network failures without leaking the token', async () => {
    const fetchImpl = (() => {
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const client = new OctokitGitHubClient({ owner: 'o', repo: 'r', token: TOKEN, fetchImpl });

    const error = await client.listOpenIssues().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitHubError);
    expect((error as Error).message).not.toContain(TOKEN);
  });
});
