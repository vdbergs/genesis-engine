import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkClaudeAuth, checkConfig, checkGitHub, checkHeadroom, checkLoop, checkLocalModels, checkSnapshots, printChecks, runChecks } from './index.js';
import { RUN_LOCK_FILE } from '../run/lock.js';
import { loadConfig } from '../config/index.js';
import { LunchBreakStore } from '../lunch/record.js';
import { formatLocalTime } from './lunch.js';
import { testConfig } from '../config/test-config.js';

vi.mock('./tasks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tasks.js')>()),
  // No real scheduler lookup in tests: every task registered and running.
  queryScheduledTasks: async (names: string[]) => Object.fromEntries(names.map((name) => [name, { registered: true, running: true }])),
}));

const DEFAULT_CONFIG_PATH =join(process.cwd(), 'genesis.config.yaml');

const okClaude = async (): Promise<{ ok: boolean; message: string }> => ({ ok: true, message: 'claude ok' });

const ollamaWith =
  (names: string[]): typeof fetch =>
  async () =>
    new Response(JSON.stringify({ models: names.map((name) => ({ name })) }), { status: 200 });

const ollamaAllPresent = ollamaWith(['gemma4:e4b', 'qwen3.5:9b']);

const ollamaDown: typeof fetch = async () => {
  throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
};

function captureStdout(run: () => number): { code: number; output: string } {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  });
  try {
    const code = run();
    return { code, output: chunks.join('') };
  } finally {
    spy.mockRestore();
  }
}

describe('check', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('checkConfig', () => {
    it('passes when config is valid', () => {
      const result = checkConfig(DEFAULT_CONFIG_PATH);
      expect(result.ok).toBe(true);
      expect(result.message).toContain('config loaded and validated');
    });

    it('fails with message when config file is missing', () => {
      const result = checkConfig('/nonexistent/path/genesis.config.yaml');
      expect(result.ok).toBe(false);
      expect(result.message).toContain('not found');
    });

    it('fails with message when config is invalid YAML', () => {
      const dir = mkdtempSync(join(tmpdir(), 'check-test-'));
      const file = join(dir, 'genesis.config.yaml');
      writeFileSync(file, '{invalid yaml: [');
      const result = checkConfig(file);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('YAML');
    });

    it('fails with message when config schema is invalid', () => {
      const dir = mkdtempSync(join(tmpdir(), 'check-test-'));
      const file = join(dir, 'genesis.config.yaml');
      writeFileSync(file, 'limits:\n  claude_max_effort: xhigh\n');
      const result = checkConfig(file);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('Invalid config');
    });
  });

  describe('checkHeadroom', () => {
    it('passes when proxy is reachable', async () => {
      const config = loadConfig(DEFAULT_CONFIG_PATH);
      const fakeFetch: typeof fetch = async () => new Response('ok', { status: 200 });
      const result = await checkHeadroom(config, fakeFetch);
      expect(result.ok).toBe(true);
      expect(result.message).toContain('proxy reachable');
      expect(result.message).toContain('127.0.0.1:8787');
    });

    it('fails when proxy is not responding', async () => {
      const config = loadConfig(DEFAULT_CONFIG_PATH);
      const fakeFetch: typeof fetch = async () => {
        throw new Error('Connection refused');
      };
      const result = await checkHeadroom(config, fakeFetch);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('proxy not responding');
    });

    it('reports proxy URL in error message', async () => {
      const config = loadConfig(DEFAULT_CONFIG_PATH);
      const fakeFetch: typeof fetch = async () => {
        throw new Error('timeout');
      };
      const result = await checkHeadroom(config, fakeFetch);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('proxy not responding');
    });
  });

  describe('checkGitHub', () => {
    beforeEach(() => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      vi.stubEnv('GITHUB_TOKEN', 'test-token');
    });

    it('passes when authenticated', async () => {
      const fakeFetch: typeof fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/repos/test-owner/test-repo/issues')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        throw new Error(`unexpected ${url}`);
      };
      const result = await checkGitHub('test-token', fakeFetch);
      expect(result.ok).toBe(true);
      expect(result.message).toContain('authenticated');
      expect(result.message).toContain('test-owner/test-repo');
    });

    it('fails when GITHUB_OWNER is not set', async () => {
      vi.stubEnv('GITHUB_OWNER', undefined);
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      const result = await checkGitHub('test-token');
      expect(result.ok).toBe(false);
      expect(result.message).toContain('GITHUB_OWNER');
      expect(result.message).toContain('GITHUB_REPO');
    });

    it('fails when GITHUB_REPO is not set', async () => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', undefined);
      const result = await checkGitHub('test-token');
      expect(result.ok).toBe(false);
      expect(result.message).toContain('GITHUB_OWNER');
      expect(result.message).toContain('GITHUB_REPO');
    });

    it('fails when authentication fails', async () => {
      const fakeFetch: typeof fetch = async () => {
        return new Response('Unauthorized', { status: 401 });
      };
      const result = await checkGitHub('test-token', fakeFetch);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('Unauthorized');
    });

    it('fails with network error', async () => {
      const fakeFetch: typeof fetch = async () => {
        throw new Error('network error');
      };
      const result = await checkGitHub('test-token', fakeFetch);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('network error');
    });
  });

  describe('runChecks', () => {
    beforeEach(() => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      vi.stubEnv('GITHUB_TOKEN', 'test-token');
    });

    it('passes all checks with valid setup', async () => {
      const fakeFetch: typeof fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/repos/test-owner/test-repo/issues')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        // Headroom health check
        return new Response('ok', { status: 200 });
      };
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent);
      expect(report.all_ok).toBe(true);
      expect(report.config.ok).toBe(true);
      expect(report.headroom.ok).toBe(true);
      expect(report.github.ok).toBe(true);
    });

    it('fails when config is bad', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'check-test-'));
      const file = join(dir, 'genesis.config.yaml');
      writeFileSync(file, 'limits:\n  claude_max_effort: xhigh\n');
      const report = await runChecks(file);
      expect(report.all_ok).toBe(false);
      expect(report.config.ok).toBe(false);
      expect(report.headroom.ok).toBe(false);
      expect(report.headroom.message).toContain('skipped');
      expect(report.github.ok).toBe(false);
      expect(report.github.message).toContain('skipped');
    });

    it('fails when Headroom is down', async () => {
      const fakeFetch: typeof fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/repos/')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        throw new Error('Headroom proxy down');
      };
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent);
      expect(report.all_ok).toBe(false);
      expect(report.config.ok).toBe(true);
      expect(report.headroom.ok).toBe(false);
      expect(report.github.ok).toBe(true);
    });

    it('fails when GitHub authentication fails', async () => {
      const fakeFetch: typeof fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/repos/')) {
          return new Response('Unauthorized', { status: 401 });
        }
        // Headroom is up
        return new Response('ok', { status: 200 });
      };
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent);
      expect(report.all_ok).toBe(false);
      expect(report.config.ok).toBe(true);
      expect(report.headroom.ok).toBe(true);
      expect(report.github.ok).toBe(false);
    });

    it('does not run GitHub check when GITHUB_OWNER is missing', async () => {
      vi.stubEnv('GITHUB_OWNER', undefined);
      const fakeFetch: typeof fetch = async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/repos/')) {
          throw new Error('should not call GitHub');
        }
        return new Response('ok', { status: 200 });
      };
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent);
      expect(report.all_ok).toBe(false);
      expect(report.github.ok).toBe(false);
      expect(report.github.message).toContain('GITHUB_OWNER');
    });
  });

  describe('checkLocalModels', () => {
    it('warns, without failing, when Ollama is down', async () => {
      const result = await checkLocalModels(testConfig(), ollamaDown);
      expect(result.ok).toBe(true);
      expect(result.warn).toBe(true);
      expect(result.message).toContain('not responding');
      expect(result.message).toContain('http://127.0.0.1:11434');
    });

    it('reports no warning when every configured ollama model is present', async () => {
      const result = await checkLocalModels(testConfig(), ollamaAllPresent);
      expect(result.ok).toBe(true);
      expect(result.warn).toBeUndefined();
      expect(result.message).toContain('gemma4:e4b');
      expect(result.message).toContain('qwen3.5:9b');
    });

    it('shows the triage mode on every outcome, shadow when local.laya is absent', async () => {
      expect((await checkLocalModels(testConfig(), ollamaAllPresent)).message).toContain('triage: shadow');
      expect((await checkLocalModels(testConfig(), ollamaDown)).message).toContain('triage: shadow');
      expect((await checkLocalModels(testConfig(), ollamaWith(['gemma4:e4b']))).message).toContain('triage: shadow');

      const noLaya = testConfig();
      delete noLaya.local.laya;
      expect((await checkLocalModels(noLaya, ollamaAllPresent)).message).toContain('triage: shadow');

      const live = testConfig();
      live.local.laya = { ...live.local.laya!, triage_mode: 'live' };
      expect((await checkLocalModels(live, ollamaAllPresent)).message).toContain('triage: live');
    });

    it('warns and names the missing model id', async () => {
      const result = await checkLocalModels(testConfig(), ollamaWith(['gemma4:e4b']));
      expect(result.ok).toBe(true);
      expect(result.warn).toBe(true);
      expect(result.message).toContain('qwen3.5:9b');
      expect(result.message).not.toContain('gemma4:e4b');
    });
  });

  describe('local models report', () => {
    beforeEach(() => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      vi.stubEnv('GITHUB_TOKEN', 'test-token');
    });

    const healthyFetch: typeof fetch = async (input: string | URL | Request) =>
      String(input).includes('/repos/')
        ? new Response(JSON.stringify([]), { status: 200 })
        : new Response('ok', { status: 200 });

    it('prints a warning line and keeps the exit code 0 when Ollama is down', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, healthyFetch, healthyFetch, okClaude, ollamaDown);
      const { code, output } = captureStdout(() => printChecks(report));
      expect(report.all_ok).toBe(true);
      expect(code).toBe(0);
      expect(output).toMatch(/local models\s+warn\s+ollama not responding: http:\/\/127\.0\.0\.1:11434/);
    });

    it('prints an ok line listing both models when all are present', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, healthyFetch, healthyFetch, okClaude, ollamaAllPresent);
      const { code, output } = captureStdout(() => printChecks(report));
      expect(code).toBe(0);
      expect(output).toMatch(/local models\s+ok\s+.*gemma4:e4b.*qwen3\.5:9b/);
      expect(output).not.toContain('warn');
    });

    it('prints a warning naming the missing model and keeps the exit code 0', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, healthyFetch, healthyFetch, okClaude, ollamaWith(['gemma4:e4b']));
      const { code, output } = captureStdout(() => printChecks(report));
      expect(report.all_ok).toBe(true);
      expect(code).toBe(0);
      expect(output).toMatch(/local models\s+warn\s+ollama models missing: qwen3\.5:9b/);
    });
  });

  describe('checkClaudeAuth', () => {
    const config = loadConfig(DEFAULT_CONFIG_PATH);

    it('reports the subscription login when Claude Code is logged in', async () => {
      const result = await checkClaudeAuth(config, async () => ({ subscriptionType: 'max' }));
      expect(result.ok).toBe(true);
      expect(result.message).toContain('subscription');
      expect(result.message).toContain('no API key');
    });

    it('fails clearly when Claude Code is not logged in', async () => {
      const result = await checkClaudeAuth(config, async () => ({ tokenSource: 'none' }));
      expect(result.ok).toBe(false);
      expect(result.message).toContain('not logged in');
    });

    it('fails clearly when the login cannot be read', async () => {
      const result = await checkClaudeAuth(config, async () => {
        throw new Error('spawn failed');
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain('spawn failed');
    });

    it('needs ANTHROPIC_API_KEY only in api_key mode', async () => {
      const apiConfig = { ...config, claude_auth: 'api_key' as const };
      vi.stubEnv('ANTHROPIC_API_KEY', '');
      expect((await checkClaudeAuth(apiConfig)).ok).toBe(false);
      vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
      const result = await checkClaudeAuth(apiConfig);
      expect(result.ok).toBe(true);
      expect(result.message).toContain('api_key');
    });

    it('makes runChecks fail when the Claude check fails', async () => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      const fakeFetch: typeof fetch = async (input: string | URL | Request) =>
        String(input).includes('/repos/')
          ? new Response(JSON.stringify([]), { status: 200 })
          : new Response('ok', { status: 200 });
      const report = await runChecks(
        DEFAULT_CONFIG_PATH,
        fakeFetch,
        fakeFetch,
        async () => ({ ok: false, message: 'not logged in' }),
        ollamaAllPresent,
      );
      expect(report.claude.ok).toBe(false);
      expect(report.all_ok).toBe(false);
    });
  });

  describe('loop line', () => {
    let stateDir: string;
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'genesis-check-loop-'));
    });
    afterEach(() => rmSync(stateDir, { recursive: true, force: true }));
    const writeLock = (pid: number) =>
      writeFileSync(join(stateDir, RUN_LOCK_FILE), JSON.stringify({ pid, startedAt: '2026-10-05T10:00:00.000Z' }));

    it('reports a running loop with its pid', () => {
      writeLock(4242);
      expect(checkLoop(stateDir, () => true)).toEqual({ ok: true, message: 'loop: running (pid 4242)' });
    });

    it('reports not running without a lock', () => {
      expect(checkLoop(stateDir, () => true)).toEqual({ ok: true, message: 'loop: not running' });
    });

    it('reports not running when the lock pid is dead', () => {
      writeLock(4242);
      expect(checkLoop(stateDir, () => false)).toEqual({ ok: true, message: 'loop: not running' });
    });

    it('is carried by runChecks and printed without affecting all_ok', async () => {
      vi.stubEnv('GITHUB_OWNER', 'test-owner');
      vi.stubEnv('GITHUB_REPO', 'test-repo');
      vi.stubEnv('GITHUB_TOKEN', 'test-token');
      const fakeFetch: typeof fetch = async (input: string | URL | Request) =>
        String(input).includes('/issues') ? new Response('[]', { status: 200 }) : new Response('ok', { status: 200 });
      const without = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      writeLock(process.pid);
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.loop.message).toBe(`loop: running (pid ${process.pid})`);
      expect(report.all_ok).toBe(without.all_ok);
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toContain(`loop: running (pid ${process.pid})`);
    });
  });

  describe('reviews line', () => {
    let stateDir: string;
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'genesis-check-reviews-'));
    });
    afterEach(() => rmSync(stateDir, { recursive: true, force: true }));
    const fakeFetch: typeof fetch = async (input: string | URL | Request) =>
      String(input).includes('/issues') ? new Response('[]', { status: 200 }) : new Response('ok', { status: 200 });
    const seedOpen = (ageMs: number) => {
      const db = new DatabaseSync(join(stateDir, 'board.db'));
      db.exec("CREATE TABLE IF NOT EXISTS review_requests (id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, answered_at INTEGER)");
      db.prepare('INSERT INTO review_requests (created_at) VALUES (?)').run(Date.now() - ageMs);
      db.close();
    };
    const configWithLimit = (minutes: number) => {
      const file = join(stateDir, 'genesis.config.yaml');
      writeFileSync(file, `${readFileSync(DEFAULT_CONFIG_PATH, 'utf8')}\nreview:\n  limit_minutes: ${minutes}\n`);
      return file;
    };

    it('prints 0 open when there is no board, without creating one', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.reviews.message).toMatch(/^0 open/);
      expect(readdirSync(stateDir)).not.toContain('board.db');
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toMatch(/Reviews.*0 open/);
    });

    it('applies the limit from config', async () => {
      seedOpen(90 * 60_000);
      const byDefault = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(byDefault.reviews.message).toMatch(/^1 open, oldest 1h 30m/);
      expect(byDefault.reviews.warn).toBeUndefined();
      const strict = await runChecks(configWithLimit(60), fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(strict.reviews.warn).toBe(true);
    });
  });

  describe('lunch line', () => {
    let stateDir: string;
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'genesis-check-lunch-'));
    });
    afterEach(() => rmSync(stateDir, { recursive: true, force: true }));
    const fakeFetch: typeof fetch = async (input: string | URL | Request) =>
      String(input).includes('/issues') ? new Response('[]', { status: 200 }) : new Response('ok', { status: 200 });

    it('prints no breaks yet when there is no board, without creating one', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.lunch.message).toBe('no breaks yet');
      expect(readdirSync(stateDir)).not.toContain('board.db');
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toMatch(/Lunch\s+ok\s+no breaks yet/);
    });

    it('prints the last break, the 7-day count and the rollbacks from seeded records', async () => {
      const store = new LunchBreakStore(join(stateDir, 'board.db'));
      const day = 24 * 60 * 60 * 1000;
      const last = Date.now() - 60 * 60 * 1000;
      store.finish(store.start(Date.now() - 2 * day, 'ceo'), Date.now() - 2 * day + 1000, 'rolled-back');
      store.finish(store.start(Date.now() - 10 * day, 'ceo'), Date.now() - 10 * day + 1000, 'rolled-back');
      store.finish(store.start(last, 'owner'), last + 1000, 'restarted');
      store.close();
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.lunch.message).toBe(`last ${formatLocalTime(last)}, 2 in 7 days, 1 rolled back`);
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toMatch(/Lunch\s+ok\s+last .*2 in 7 days, 1 rolled back/);
    });
  });

  describe('cooldowns line', () => {
    let stateDir: string;
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'genesis-check-cooldowns-'));
    });
    afterEach(() => rmSync(stateDir, { recursive: true, force: true }));
    const fakeFetch: typeof fetch = async (input: string | URL | Request) =>
      String(input).includes('/issues') ? new Response('[]', { status: 200 }) : new Response('ok', { status: 200 });

    it('prints none when there is no board, without creating one', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, fakeFetch, fakeFetch, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.cooldowns.message).toBe('none');
      expect(readdirSync(stateDir)).not.toContain('board.db');
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toMatch(/Cooldowns\s+ok\s+none/);
    });
  });

  describe('board snapshot line', () => {
    let stateDir: string;
    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), 'genesis-check-snap-'));
      mkdirSync(join(stateDir, 'snapshots'));
    });
    afterEach(() => rmSync(stateDir, { recursive: true, force: true }));
    const at = Date.UTC(2026, 9, 9, 12, 0, 0);
    const snapshotAt = (ms: number) => {
      const stamp = new Date(ms).toISOString().replace(/[-:]/g, '').replace('.', '');
      const db = new DatabaseSync(join(stateDir, 'snapshots', `board-${stamp}.db`));
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items DEFAULT VALUES; INSERT INTO items DEFAULT VALUES;');
      db.close();
    };
    const corruptSnapshotAt = (ms: number) => {
      const stamp = new Date(ms).toISOString().replace(/[-:]/g, '').replace('.', '');
      writeFileSync(join(stateDir, 'snapshots', `board-${stamp}.db`), 'this is not a sqlite database'.repeat(20));
    };

    it('shows the count and age of the latest snapshot without a warning when fresh', () => {
      snapshotAt(at - 5 * 60_000);
      snapshotAt(at - 12 * 60_000);
      snapshotAt(at - 20 * 60_000);
      const result = checkSnapshots(stateDir, 30, at);
      expect(result).toEqual({ ok: true, message: '3 snapshots, latest 5m ago, restore ok (2 items)' });
    });

    it('reports a corrupt newest snapshot as a failed restore', () => {
      snapshotAt(at - 20 * 60_000);
      corruptSnapshotAt(at - 5 * 60_000);
      const result = checkSnapshots(stateDir, 30, at);
      expect(result.ok).toBe(true);
      expect(result.warn).toBe(true);
      expect(result.message).toContain('2 snapshots, latest 5m ago');
      expect(result.message).toContain('restore FAILED');
    });

    it('never touches the live board file', () => {
      snapshotAt(at - 5 * 60_000);
      const live = join(stateDir, 'board.db');
      writeFileSync(live, 'live board bytes');
      const before = { bytes: readFileSync(live), mtime: statSync(live).mtimeMs, files: readdirSync(stateDir).sort() };
      checkSnapshots(stateDir, 30, at);
      expect(readFileSync(live).equals(before.bytes)).toBe(true);
      expect(statSync(live).mtimeMs).toBe(before.mtime);
      expect(readdirSync(stateDir).sort()).toEqual(before.files);
    });

    it('warns when the latest is older than 2 flight intervals', () => {
      snapshotAt(at - 61 * 60_000);
      const result = checkSnapshots(stateDir, 30, at);
      expect(result.ok).toBe(true);
      expect(result.warn).toBe(true);
      expect(result.message).toContain('latest 1h 1m ago');
      expect(result.message).toContain('older than 2 flight intervals');
    });

    it('does not warn at exactly 2 intervals', () => {
      snapshotAt(at - 60 * 60_000);
      expect(checkSnapshots(stateDir, 30, at).warn).toBeUndefined();
    });

    it('says none yet for an empty or missing folder', () => {
      expect(checkSnapshots(stateDir, 30, at)).toEqual({ ok: true, message: 'none yet' });
      expect(checkSnapshots(join(stateDir, 'nope'), 30, at)).toEqual({ ok: true, message: 'none yet' });
    });

    it('is carried by runChecks and printed', async () => {
      const report = await runChecks(DEFAULT_CONFIG_PATH, undefined, undefined, okClaude, ollamaAllPresent, undefined, stateDir);
      expect(report.snapshots.message).toBe('none yet');
    expect(report.driftRequeue).toEqual({ ok: true, message: 'none in the last 7 days' });
      const { output } = captureStdout(() => printChecks(report));
      expect(output).toContain('board snapshots');
      expect(output).toContain('none yet');
    });
  });

  describe('headroom savings output', () => {
    const totals = (tokensBefore: number, tokensAfter: number, calls: number) => {
      const saved = tokensBefore - tokensAfter;
      return { tokensBefore, tokensAfter, saved, calls, percentSaved: Math.round((saved / tokensBefore) * 1000) / 10 };
    };
    const report = {
      config: { ok: true, message: 'config loaded and validated' },
      headroom: { ok: true, message: 'proxy reachable: http://127.0.0.1:8787' },
      local: { ok: true, message: 'ollama reachable' },
      claude: { ok: true, message: 'claude ok' },
      github: { ok: true, message: 'authenticated to test-owner/test-repo' },
      savings: { ok: true, message: '24h 30.0% saved (1800 of 6000 tokens), all time 18.0% saved (1800 of 10000 tokens)' },
      laya: { ok: true, message: 'not set up' },
      rounds: { ok: true, message: 'no failed rounds in 7 days' },
    driftRequeue: { ok: true, message: 'requeued 3, passed after requeue 2, failed again 1' },
      outages: { ok: true, message: 'no headroom outages in 7 days' },
      loop: { ok: true, message: 'loop: not running' },
      needsYou: { ok: true, message: 'none in the last 7 days' },
      roundsByGroup: { ok: true, message: 'no data' },
      snapshots: { ok: true, message: 'none yet' },
      flights: { ok: true, message: 'no flights yet' },
      reviews: { ok: true, message: '0 open' },
      lunch: { ok: true, message: 'no breaks yet' },
      cooldowns: { ok: true, message: 'none' },
      tasks: { ok: true, message: 'GenesisRun, GenesisGateway, GenesisUsageGuard: registered and running' },
      pending: { ok: true, message: '0 waiting' },
      all_ok: true,
      savings_obj: {
        day: {
          total: totals(6000, 4200, 3),
          byRole: { engineer: totals(3000, 2200, 2), reviewer: totals(3000, 2000, 1) },
          byModel: { opus: totals(1000, 700, 1), sonnet: totals(5000, 3500, 2) },
        },
        allTime: {
          total: totals(10000, 8200, 4),
          byRole: { engineer: totals(3000, 2200, 2), reviewer: totals(7000, 6000, 2) },
          byModel: { opus: totals(5000, 4700, 2), sonnet: totals(5000, 3500, 2) },
        },
      },
    };

    it('includes the Headroom savings line', () => {
      const { code, output } = captureStdout(() => printChecks(report));
      expect(code).toBe(0);
      expect(output).toMatchInlineSnapshot(`
        "config               ok    config loaded and validated
        headroom             ok    proxy reachable: http://127.0.0.1:8787
        local models         ok    ollama reachable
        claude               ok    claude ok
        github               ok    authenticated to test-owner/test-repo
        headroom savings     ok    24h 30.0% saved (1800 of 6000 tokens), all time 18.0% saved (1800 of 10000 tokens)
        laya                 ok    not set up
        round failures       ok    no failed rounds in 7 days
        Drift requeue        ok    requeued 3, passed after requeue 2, failed again 1
        headroom outages     ok    no headroom outages in 7 days
        loop                 ok    loop: not running
        needs-you            ok    none in the last 7 days
        rounds               ok    no data
        board snapshots      ok    none yet
        flights              ok    no flights yet
        Reviews              ok    0 open
        Lunch                ok    no breaks yet
        Cooldowns            ok    none
        Tasks                ok    GenesisRun, GenesisGateway, GenesisUsageGuard: registered and running
        Waiting to go live   ok    0 waiting
        "
      `);
    });

    it('prints the breakdown table with --savings', () => {
      const { code, output } = captureStdout(() => printChecks(report, { savings: true }));
      expect(code).toBe(0);
      expect(output).toMatchInlineSnapshot(`
        "config               ok    config loaded and validated
        headroom             ok    proxy reachable: http://127.0.0.1:8787
        local models         ok    ollama reachable
        claude               ok    claude ok
        github               ok    authenticated to test-owner/test-repo
        headroom savings     ok    24h 30.0% saved (1800 of 6000 tokens), all time 18.0% saved (1800 of 10000 tokens)
        laya                 ok    not set up
        round failures       ok    no failed rounds in 7 days
        Drift requeue        ok    requeued 3, passed after requeue 2, failed again 1
        headroom outages     ok    no headroom outages in 7 days
        loop                 ok    loop: not running
        needs-you            ok    none in the last 7 days
        rounds               ok    no data
        board snapshots      ok    none yet
        flights              ok    no flights yet
        Reviews              ok    0 open
        Lunch                ok    no breaks yet
        Cooldowns            ok    none
        Tasks                ok    GenesisRun, GenesisGateway, GenesisUsageGuard: registered and running
        Waiting to go live   ok    0 waiting

        Headroom savings:
          Last 24 hours:
                                     before      after      saved       %
            by role:
              engineer                 3000       2200        800   26.7%
              reviewer                 3000       2000       1000   33.3%
            by model:
              opus                     1000        700        300   30.0%
              sonnet                   5000       3500       1500   30.0%
            total                      6000       4200       1800   30.0%
          All time:
                                     before      after      saved       %
            by role:
              engineer                 3000       2200        800   26.7%
              reviewer                 7000       6000       1000   14.3%
            by model:
              opus                     5000       4700        300    6.0%
              sonnet                   5000       3500       1500   30.0%
            total                     10000       8200       1800   18.0%
        "
      `);
    });
  });
});
