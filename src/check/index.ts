/**
 * Genesis Engine health check: validates config, Headroom, and GitHub access.
 *
 * The `genesis check` command loads and validates config, pings Headroom health,
 * and verifies GitHub access with a read-only call. Prints one line per check.
 * All success: exit 0. Any failure: exit 1.
 */

import { checkHealth, normalizeProxyUrl } from '../providers/headroom.js';
import { loadConfig } from '../config/index.js';
import type { GenesisConfig } from '../config/index.js';
import { OctokitGitHubClient } from '../github/index.js';

export interface CheckResult {
  ok: boolean;
  message: string;
}

export interface CheckReport {
  config: CheckResult;
  headroom: CheckResult;
  github: CheckResult;
  all_ok: boolean;
  config_obj?: GenesisConfig;
}

/** Format a result line for CLI output. */
function formatResult(name: string, result: CheckResult): string {
  const status = result.ok ? 'ok' : 'fail';
  return `${name.padEnd(20)} ${status.padEnd(4)}  ${result.message}`;
}

/**
 * Load and validate the config file.
 * @param configPath optional path; resolves using the config loader rules
 */
export function checkConfig(configPath?: string): CheckResult {
  try {
    loadConfig(configPath);
    return { ok: true, message: 'config loaded and validated' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: detail };
  }
}

/**
 * Check Headroom proxy health.
 * @param config parsed config with compression.proxy
 * @param fetchFn optional fetch implementation (injected for tests)
 */
export async function checkHeadroom(config: GenesisConfig, fetchFn?: typeof fetch): Promise<CheckResult> {
  try {
    const proxyUrl = normalizeProxyUrl(config.compression.proxy);
    const options = fetchFn ? { fetchFn: fetchFn as (url: string, init?: { signal?: AbortSignal }) => Promise<unknown> } : {};
    const healthy = await checkHealth(proxyUrl, options);
    if (healthy) {
      return { ok: true, message: `proxy reachable: ${proxyUrl}` };
    }
    return { ok: false, message: `proxy not responding: ${proxyUrl}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: detail };
  }
}

/**
 * Check GitHub access using a read-only call (listOpenIssues).
 * Repo owner and name come from GITHUB_OWNER and GITHUB_REPO env vars.
 * @param token GitHub token (from env var GITHUB_TOKEN by default)
 * @param fetchImpl optional fetch implementation (injected for tests)
 */
export async function checkGitHub(token?: string, fetchImpl?: typeof fetch): Promise<CheckResult> {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;

  if (!owner || !repo) {
    return {
      ok: false,
      message: 'GitHub owner/repo not set: set GITHUB_OWNER and GITHUB_REPO env vars',
    };
  }

  try {
    const client = new OctokitGitHubClient({ owner, repo, token, fetchImpl });
    await client.listOpenIssues();
    return { ok: true, message: `authenticated to ${owner}/${repo}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: detail };
  }
}

/**
 * Run all checks and return a report.
 * @param configPath optional config file path
 * @param headroomFetch optional fetch for Headroom (injected for tests)
 * @param githubFetch optional fetch for GitHub (injected for tests)
 */
export async function runChecks(
  configPath?: string,
  headroomFetch?: typeof fetch,
  githubFetch?: typeof fetch,
): Promise<CheckReport> {
  const config_result = checkConfig(configPath);
  let config: GenesisConfig | null = null;
  try {
    config = loadConfig(configPath);
  } catch {
    // Config failed to load; continue with stubs for other checks
  }

  const headroom_result = config
    ? await checkHeadroom(config, headroomFetch)
    : { ok: false, message: 'skipped: config failed to load' };

  const token = process.env.GITHUB_TOKEN;
  const github_result = config ? await checkGitHub(token, githubFetch) : { ok: false, message: 'skipped: config failed to load' };

  return {
    config: config_result,
    headroom: headroom_result,
    github: github_result,
    all_ok: config_result.ok && headroom_result.ok && github_result.ok,
    config_obj: config ?? undefined,
  };
}

/** Print the model and role table with clamped efforts. */
function printConfigTable(config: GenesisConfig): void {
  process.stdout.write('\nModels:\n');
  for (const [name, def] of Object.entries(config.models)) {
    const provider = def.provider.padEnd(15);
    const id = def.id.padEnd(20);
    process.stdout.write(`  ${name.padEnd(10)} ${provider} ${id}\n`);
  }

  process.stdout.write('\nRoles:\n');
  for (const [name, assignment] of Object.entries(config.roles)) {
    const model = assignment.model.padEnd(10);
    const effort = (assignment.effort ?? '(none)').padEnd(10);
    process.stdout.write(`  ${name.padEnd(20)} model=${model} effort=${effort}\n`);
  }
}

/**
 * Print check results to stdout, one per line, and return the exit code.
 */
export function printChecks(report: CheckReport): number {
  process.stdout.write(formatResult('config', report.config) + '\n');
  process.stdout.write(formatResult('headroom', report.headroom) + '\n');
  process.stdout.write(formatResult('github', report.github) + '\n');

  if (report.config_obj) {
    printConfigTable(report.config_obj);
  }

  return report.all_ok ? 0 : 1;
}
