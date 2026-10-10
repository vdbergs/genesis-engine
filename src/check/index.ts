/**
 * Genesis Engine health check: validates config, Headroom, and GitHub access.
 *
 * The `genesis check` command loads and validates config, pings Headroom health,
 * and verifies GitHub access with a read-only call. Prints one line per check.
 * All success: exit 0. Any failure: exit 1.
 */

import { query, type AccountInfo, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { checkHealth, normalizeProxyUrl } from '../providers/headroom.js';
import { buildAgentEnv } from '../providers/claude-agent.js';
import { createLocalModelClient } from '../providers/client-factory.js';
import { loadConfig } from '../config/index.js';
import type { GenesisConfig } from '../config/index.js';
import { OctokitGitHubClient } from '../github/index.js';
import { defaultLedgerDbPath } from '../savings/ledger.js';
import { checkSavings, formatSavingsTable, type LedgerSavings } from './savings.js';
import { boardStateDir, findActiveRun } from '../run/lock.js';
import { defaultShadowDbPath } from '../dispatcher/shadow.js';
import { checkLaya } from './laya.js';
import { EventLog } from '../events/index.js';
import { collectFactoryStats } from '../ceo/factory-stats.js';
import { topNeedsYouReasons } from '../needs-you/reasons.js';
import { checkOutages } from './outages.js';
import { checkFlights, formatAge } from './flights.js';
import { checkReviews } from './reviews.js';
import { checkLunch } from './lunch.js';
import { checkCooldowns } from './cooldowns.js';
import { checkBoardPending } from './pending.js';
import { LUNCH_DEFAULTS, lunchSettings } from '../lunch/index.js';
import { checkTasks, queryScheduledTasks, type TaskQuery } from './tasks.js';
import { boardDbPath } from '../board/index.js';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkDriftRequeue } from './drift-requeue.js';
import { checkRounds } from './rounds.js';
import { checkRoundsByGroup } from './rounds-by-group.js';
import { join } from 'node:path';
import { latestSnapshotAge, listSnapshots, verifySnapshot } from '../board/snapshot.js';

export interface CheckResult {
  ok: boolean;
  message: string;
  /** Set when the result is a non-fatal warning; `ok` stays true. */
  warn?: boolean;
}

export interface CheckReport {
  config: CheckResult;
  headroom: CheckResult;
  local: CheckResult;
  claude: CheckResult;
  github: CheckResult;
  /** Headroom savings from the per-call ledger; information only, it never fails the check. */
  savings: CheckResult;
  /** Laya mode, agreement and fallbacks per decision type; low agreement warns, it never fails the check. */
  laya: CheckResult;
  /** Top round failure reasons over 7 days and tickets needing 3+ rounds; information only, it never fails the check. */
  rounds: CheckResult;
  /** Drift requeues over 7 days: requeued, passed after requeue, failed again; information only. */
  driftRequeue: CheckResult;
  /** Headroom outages and downtime over 7 days, plus any open outage; information only. */
  outages: CheckResult;
  /** Whether a factory loop holds the run lock; information only, it never fails the check. */
  loop: CheckResult;
  /** The top 3 needs-you reasons over the last 7 days; information only, it never fails the check. */
  needsYou: CheckResult;
  /** The categories and plan sizes with the highest share of tickets needing 3+ rounds; information only. */
  roundsByGroup: CheckResult;
  /** Age of the latest automatic board snapshot; old ones warn, it never fails the check. */
  snapshots: CheckResult;
  /** Last flight, flights flown and skipped, crates shipped over 7 days; old last flight warns, never fails check. */
  flights: CheckResult;
  /** Open review requests, the oldest waiting and answered in 7 days; an old open request warns, never fails check. */
  reviews: CheckResult;
  /** Last lunch break, breaks and rollbacks over 7 days; information only, it never fails check. */
  lunch: CheckResult;
  /** Tickets in failure cooldown, the longest remaining, cooldowns over 7 days; information only, it never fails check. */
  cooldowns: CheckResult;
  /** Whether the Genesis scheduled tasks are registered and running; a missing or stopped one warns, never fails check. */
  tasks: CheckResult;
  /** Changes waiting to go live (urgent and routine) and how long the oldest has waited; a long wait warns, never fails check. */
  pending: CheckResult;
  all_ok: boolean;
  config_obj?: GenesisConfig;
  savings_obj?: LedgerSavings;
}

/** Format a result line for CLI output. */
function formatResult(name: string, result: CheckResult): string {
  const status = result.warn ? 'warn' : result.ok ? 'ok' : 'fail';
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

const OLLAMA_TIMEOUT_MS = 2000;

/**
 * Check the local Ollama server and that every configured ollama model id is pulled.
 * Down or missing models are warnings: the overall result stays ok.
 * @param config parsed config with local.ollama and the ollama models
 * @param fetchFn optional fetch implementation (injected for tests)
 */
export async function checkLocalModels(config: GenesisConfig, fetchFn: typeof fetch = fetch): Promise<CheckResult> {
  const { ollamaUrl } = createLocalModelClient(config.local);
  const triage = `triage: ${config.local.laya?.triage_mode ?? 'shadow'}`;
  const ids = Object.values(config.models)
    .filter((model) => model.provider === 'ollama')
    .map((model) => model.id);
  let pulled: Set<string>;
  try {
    const response = await fetchFn(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const body = (await response.json()) as { models?: { name: string }[] };
    pulled = new Set((body.models ?? []).map((model) => model.name));
  } catch {
    return { ok: true, warn: true, message: `ollama not responding: ${ollamaUrl}, ${triage}` };
  }
  const missing = ids.filter((id) => !pulled.has(id));
  if (missing.length > 0) {
    return { ok: true, warn: true, message: `ollama models missing: ${missing.join(', ')} (run ollama pull), ${triage}` };
  }
  return { ok: true, message: `ollama reachable: ${ollamaUrl}, models present: ${ids.join(', ')}, ${triage}` };
}

/** Ask Claude Code who is logged in, without sending a model request. */
export async function fetchClaudeAccount(config: GenesisConfig): Promise<AccountInfo> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Streaming input mode with no messages: the session initialises and answers
  // control requests, and ends when released.
  const noMessages: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await gate;
        return { done: true, value: undefined };
      },
    }),
  };
  const session = query({
    prompt: noMessages,
    options: {
      env: buildAgentEnv(config.compression.proxy, 'subscription', process.env, 'check'),
      settingSources: [],
      persistSession: false,
      tools: [],
    },
  });
  try {
    return await session.accountInfo();
  } finally {
    release();
    session.close();
  }
}

/**
 * Report which Claude auth is in use, and fail clearly when it can't work:
 * `subscription` needs a Claude Code login, `api_key` needs ANTHROPIC_API_KEY.
 * @param config parsed config with claude_auth
 * @param accountFn optional account lookup (injected for tests)
 */
export async function checkClaudeAuth(
  config: GenesisConfig,
  accountFn: (config: GenesisConfig) => Promise<AccountInfo> = fetchClaudeAccount,
): Promise<CheckResult> {
  const auth = config.claude_auth ?? 'subscription';
  if (auth === 'api_key') {
    return process.env.ANTHROPIC_API_KEY
      ? { ok: true, message: 'claude auth: api_key (ANTHROPIC_API_KEY, billed per token)' }
      : { ok: false, message: 'claude auth: api_key but ANTHROPIC_API_KEY is not set' };
  }
  try {
    const account = await accountFn(config);
    const loggedIn =
      Boolean(account.email ?? account.subscriptionType) ||
      (account.tokenSource !== undefined && account.tokenSource !== 'none');
    if (!loggedIn) {
      return {
        ok: false,
        message:
          'claude auth: subscription, but Claude Code is not logged in: run `claude` and log in with the Max subscription',
      };
    }
    const plan = account.subscriptionType ? ` (${account.subscriptionType} plan)` : '';
    return { ok: true, message: `claude auth: subscription, Claude Code login${plan}, no API key` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `claude auth: subscription, could not read the Claude Code login: ${detail}` };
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
 * Report whether a factory loop is running on this board, from the run lock.
 * @param stateDir folder holding the run lock (next to board.db)
 * @param isAlive optional liveness probe (injected for tests)
 */
export function checkLoop(stateDir: string, isAlive?: (pid: number) => boolean): CheckResult {
  const holder = findActiveRun(stateDir, isAlive);
  return { ok: true, message: holder ? `loop: running (pid ${holder.pid})` : 'loop: not running' };
}

/**
 * Report the age of the newest automatic board snapshot; warns when it is older than two flight
 * intervals (no warning without a flight schedule). Information only: it never fails the check.
 * @param stateDir folder holding `snapshots/` (next to board.db)
 * @param flightMinutes minutes between flights, when flights are configured
 * @param now clock in epoch ms (injected for tests)
 */
export function checkSnapshots(stateDir: string, flightMinutes?: number, now: number = Date.now()): CheckResult {
  const dir = join(stateDir, 'snapshots');
  const age = latestSnapshotAge(dir, now);
  if (age === null) return { ok: true, message: 'none yet' };
  const names = listSnapshots(dir);
  const restore = verifySnapshot(join(dir, names[names.length - 1]));
  let message = `${names.length} snapshot${names.length === 1 ? '' : 's'}, latest ${formatAge(age)} ago, `;
  message += restore.ok ? `restore ok (${restore.rows} items)` : `restore FAILED: ${restore.error}`;
  const tooOld = flightMinutes !== undefined && age > 2 * flightMinutes * 60_000;
  if (tooOld) message += ` (older than 2 flight intervals of ${flightMinutes}m)`;
  return tooOld || !restore.ok ? { ok: true, warn: true, message } : { ok: true, message };
}

/**
 * Run all checks and return a report.
 * @param configPath optional config file path
 * @param headroomFetch optional fetch for Headroom (injected for tests)
 * @param githubFetch optional fetch for GitHub (injected for tests)
 * @param claudeCheck optional Claude auth check (injected for tests)
 * @param localFetch optional fetch for Ollama (injected for tests)
 * @param ledgerPath Headroom savings ledger path (injected for tests)
 * @param stateDir folder holding the run lock (injected for tests)
 * @param layaDbPath Laya shadow database path (injected for tests)
 * @param eventsDir folder holding the event log (injected for tests)
 * @param taskQuery scheduled task lookup (injected for tests)
 */
export async function runChecks(
  configPath?: string,
  headroomFetch?: typeof fetch,
  githubFetch?: typeof fetch,
  claudeCheck: (config: GenesisConfig) => Promise<CheckResult> = checkClaudeAuth,
  localFetch?: typeof fetch,
  ledgerPath: string = defaultLedgerDbPath(),
  stateDir: string = boardStateDir(),
  layaDbPath: string = defaultShadowDbPath(),
  eventsDir: string = boardStateDir(),
  taskQuery: TaskQuery = queryScheduledTasks,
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

  const local_result = config
    ? await checkLocalModels(config, localFetch)
    : { ok: false, message: 'skipped: config failed to load' };

  const claude_result = config
    ? await claudeCheck(config)
    : { ok: false, message: 'skipped: config failed to load' };

  const token = process.env.GITHUB_TOKEN;
  const github_result = config ? await checkGitHub(token, githubFetch) : { ok: false, message: 'skipped: config failed to load' };

  const savings = checkSavings(ledgerPath);

  return {
    config: config_result,
    headroom: headroom_result,
    local: local_result,
    claude: claude_result,
    github: github_result,
    savings: savings.result,
    laya: config
      ? checkLaya(config, { dbPath: layaDbPath, eventsDir })
      : { ok: true, message: 'skipped: config failed to load' },
    rounds: checkRounds(eventsDir),
    driftRequeue: checkDriftRequeue(eventsDir),
    outages: checkOutages(eventsDir),
    loop: checkLoop(stateDir),
    needsYou: checkNeedsYou(eventsDir),
    roundsByGroup: checkRoundsByGroup(stateDir, eventsDir),
    snapshots: checkSnapshots(stateDir, config?.flight?.minutes),
    flights: checkFlights(eventsDir, config?.flight?.minutes),
    reviews: checkBoardReviews(stateDir, config?.review?.limit_minutes),
    lunch: checkBoardLunch(stateDir),
    cooldowns: checkBoardCooldowns(stateDir),
    tasks: await checkTasks(taskQuery),
    pending: await checkBoardPending(stateDir, process.cwd(), (config ? lunchSettings(config) : LUNCH_DEFAULTS).warn_wait_hours),
    all_ok: config_result.ok && headroom_result.ok && claude_result.ok && github_result.ok,
    config_obj: config ?? undefined,
    savings_obj: savings.savings,
  };
}

/** The Reviews line from the board database in `stateDir`; read-only, so a check never creates or migrates board.db. */
export function checkBoardReviews(stateDir: string, limitMinutes?: number, now: number = Date.now()): CheckResult {
  const dbPath = boardDbPath(stateDir);
  if (!existsSync(dbPath)) return checkReviews(undefined, limitMinutes, now);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return checkReviews(db, limitMinutes, now);
  } catch (error) {
    return { ok: true, message: `could not read the board: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    db?.close();
  }
}

/** The Lunch line from the board database in `stateDir`; read-only, so a check never creates board.db. */
export function checkBoardLunch(stateDir: string, now: number = Date.now()): CheckResult {
  const dbPath = boardDbPath(stateDir);
  if (!existsSync(dbPath)) return checkLunch(undefined, now);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return checkLunch(db, now);
  } catch (error) {
    return { ok: true, message: `could not read the board: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    db?.close();
  }
}

/** The Cooldowns line from the board database in `stateDir`; read-only, so a check never creates board.db. */
export function checkBoardCooldowns(stateDir: string, now: number = Date.now()): CheckResult {
  const dbPath = boardDbPath(stateDir);
  if (!existsSync(dbPath)) return checkCooldowns(undefined, now);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return checkCooldowns(db, now);
  } catch (error) {
    return { ok: true, message: `could not read the board: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    db?.close();
  }
}

/** The top 3 needs-you reasons and their counts over the last 7 days. */
export function checkNeedsYou(eventsDir: string, now: number = Date.now()): CheckResult {
  try {
    const stats = collectFactoryStats(new EventLog({ stateDir: eventsDir }), now);
    const top = topNeedsYouReasons(stats.needsYouByReason);
    if (top.length === 0) return { ok: true, message: 'none in the last 7 days' };
    return { ok: true, message: `top reasons, last 7 days: ${top.map(([reason, n]) => `${reason} ${n}`).join(', ')}` };
  } catch (error) {
    return { ok: true, message: `could not read the event log: ${error instanceof Error ? error.message : String(error)}` };
  }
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
 * With `savings`, also print the Headroom savings table by role and by model.
 */
export function printChecks(report: CheckReport, options: { savings?: boolean } = {}): number {
  process.stdout.write(formatResult('config', report.config) + '\n');
  process.stdout.write(formatResult('headroom', report.headroom) + '\n');
  process.stdout.write(formatResult('local models', report.local) + '\n');
  process.stdout.write(formatResult('claude', report.claude) + '\n');
  process.stdout.write(formatResult('github', report.github) + '\n');
  process.stdout.write(formatResult('headroom savings', report.savings) + '\n');
  process.stdout.write(formatResult('laya', report.laya) + '\n');
  process.stdout.write(formatResult('round failures', report.rounds) + '\n');
  process.stdout.write(formatResult('Drift requeue', report.driftRequeue) + '\n');
  process.stdout.write(formatResult('headroom outages', report.outages) + '\n');
  process.stdout.write(formatResult('loop', report.loop) + '\n');
  process.stdout.write(formatResult('needs-you', report.needsYou) + '\n');
  process.stdout.write(formatResult('rounds', report.roundsByGroup) + '\n');
  process.stdout.write(formatResult('board snapshots', report.snapshots) + '\n');
  process.stdout.write(formatResult('flights', report.flights) + '\n');
  process.stdout.write(formatResult('Reviews', report.reviews) + '\n');
  process.stdout.write(formatResult('Lunch', report.lunch) + '\n');
  process.stdout.write(formatResult('Cooldowns', report.cooldowns) + '\n');
  process.stdout.write(formatResult('Tasks', report.tasks) + '\n');
  process.stdout.write(formatResult('Waiting to go live', report.pending) + '\n');

  if (options.savings) {
    process.stdout.write(formatSavingsTable(report.savings_obj));
  }

  if (report.config_obj) {
    printConfigTable(report.config_obj);
  }

  return report.all_ok ? 0 : 1;
}
