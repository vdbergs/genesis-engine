/**
 * Worker role on the Claude Agent SDK: issue to commits in a worktree.
 *
 * Runs the worker as a Claude Code session with cwd set to the issue's
 * worktree, using Claude Code's built-in file and shell tools, so it runs on
 * the Max subscription. Keeps the {@link runWorker} contract: turn counting
 * (the 40-turn early trigger), the test step after the model says it is done,
 * stop handling, and the handoff note in the prompt. The result has the same
 * shape and outcomes as `runWorker`.
 *
 * Tool use is restricted to the worktree by {@link guardToolUse}, which gates
 * every call through the SDK's `canUseTool`.
 */

import path from 'node:path';
import { realpathSync } from 'node:fs';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RoleAssignment, ToolsConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import {
  agentEffortOption,
  agentMessageError,
  buildAgentEnv,
  defaultAgentQuery,
  mapAgentError,
  resolveModelId,
  resultCacheUsage,
  resultUsage,
  type AgentQuery,
  type ClaudeAgentConfig,
} from '../providers/claude-agent.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { executeToolAsync, ToolError, verifyToolsConfig } from '../tools/index.js';
import { withCheckSlot } from '../tools/check-slots.js';
import { loadOnlyFailure } from '../tools/check-failure.js';
import { staffLinesFromAgentMessage } from '../staff/agentLines.js';
import type { StaffRecorder } from '../staff/index.js';
import { DEFAULT_PLANNER_MAX_TURNS } from './plan.js';
import type { WorkerResult } from './worker.js';
import { AMBIGUITY_RULE, DESIGN_REQUEST_RULE, REVIEW_REQUEST_RULE, buildUserPrompt, type PriorFailure, workerNotesSections } from './worker.js';

/** Claude Code's built-in tools a worker may use. */
export const WORKER_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'];

/** Parameters for running a worker on the Agent SDK. */
export interface RunAgentWorkerParams {
  issue: GitHubIssue;
  worktree: string;
  /** Claude models, Headroom proxy URL and auth mode. */
  config: ClaudeAgentConfig;
  roleConfig: RoleAssignment;
  rejectionNotes?: string[];
  /** The plan (or handoff) for this ticket, shown under "Plan for this ticket". */
  handoffNote?: string;
  /** Where the artist's design is and what it shows, when this ticket's worker asked for one. */
  designNote?: string;
  /** Non-blocking follow-ups from the reviewers: optional, only if trivial. */
  followups?: string[];
  /** Why the previous round failed (rounds 2 and later). */
  priorFailure?: PriorFailure;
  /** Stop signal: honoured at the next turn boundary (finish the turn, then stop). */
  stop?: AbortSignal;
  toolsConfig?: ToolsConfig;
  turnLimit?: number;
  testCommand?: string;
  /**
   * Model key for the scout swarm (`roles.swarm`): read-only helpers the lead engineer runs
   * in parallel through the Agent tool. Absent: no swarm.
   */
  swarm?: string;
  /** Called on every session message, so a watcher can tell a working agent from a stuck one. */
  onActivity?: () => void;
  /**
   * The staff board session for this round: what the agent says and does, its test run and
   * how it ended. Ended here when the round returns.
   */
  staff?: StaffRecorder;
  /** Runs inside the check slot, right before the full tests (e.g. rebase onto main). */
  beforeCheck?: () => Promise<void>;
  /**
   * The most minutes a round may work, not counting time waiting for a test slot (the Foreman's
   * `foreman.round_limit_minutes`). Past it the round ends at the next turn boundary like a turn limit.
   */
  roundLimitMinutes?: number;
  /** Files this ticket changed (repo-relative), to tell a load failure from a code failure. Default: git against main. */
  changedFiles?: () => Promise<string[]>;
  /** Clock, injected for testing. */
  now?: () => number;
  /** Agent SDK `query`, injected for testing. */
  query?: AgentQuery;
  /** Base environment for the session; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/** Verdict from {@link guardToolUse}. */
export type GuardVerdict = { behavior: 'allow' } | { behavior: 'deny'; message: string };

const PATH_TOOLS: Record<string, string[]> = {
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  Glob: ['path'],
  Grep: ['path'],
};

/** Resolve through symlinks as far as the path exists, so links can't escape. */
function realish(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realish(parent), path.basename(target));
  }
}

function insideWorktree(worktree: string, target: string): boolean {
  const rel = path.relative(realish(worktree), realish(path.resolve(worktree, target)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const BLOCKED_COMMANDS = /(^|[\s;&|(])(git\s+push|gh|curl|wget)(\s|$)/;

/** `npm run format` and `prettier --write .`: reformat every file, so the diff fills with unrelated changes. */
const WHOLE_REPO_FORMAT = /(^|[\s;&|(])(npm\s+run\s+format|(npx\s+)?prettier\s+(--write|-w)\s+\.(\/)?(\s|$))/;

/**
 * Git commands that move branches or worktrees. The orchestrator owns the branch;
 * on 2026-10-05 a worker's session switched the main checkout to its issue branch.
 * `git checkout <ref> -- <paths>` (restore files) and `git merge` stay allowed.
 */
const BRANCH_COMMANDS =
  /(^|[\s;&|(])git\s+(?:-c\s+\S+\s+)*(switch|worktree|stash|reset\s+--hard|clean\s+-\S*f|branch\s+-[^\s]*[dDfmM]|checkout(?![^;&|]*\s--(\s|$)))/;

/** Flags of vitest and Playwright that take the next word as their value. */
const VALUE_FLAGS = new Set([
  '--reporter', '--exclude', '-t', '--testNamePattern', '--project', '--config', '-c', '--dir', '--root', '-r',
  '--pool', '--maxWorkers', '--shard', '--outputFile', '--grep', '-g', '--grep-invert', '--workers', '-j', '--retries',
]);

/**
 * Whether a shell command runs a whole test suite: `npm test`, `npm run verify` or `npm run test…`,
 * `vitest` or `playwright test` without a file or folder to run. On 2026-10-09 workers ran the
 * full suite on their own beside the full checks, and the load made every check time out.
 */
export function runsWholeSuite(command: string): boolean {
  for (const segment of command.split(/&&|\|\||[;&|>]/)) {
    const words = segment.trim().split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, '')).filter((w) => w !== '');
    const npm = words.indexOf('npm');
    if (npm !== -1) {
      const rest = words.slice(npm + 1).filter((w) => !w.startsWith('-'));
      if (rest[0] === 'test' || rest[0] === 't') return true;
      if (rest[0] === 'run' && rest[1] !== undefined && /^(verify|test)(:|$)/.test(rest[1])) return true;
    }
    const runner = words.findIndex((w) => /(^|[\\/])(vitest|playwright)(\.m?js)?$/.test(w));
    if (runner === -1) continue;
    const isPlaywright = /playwright/.test(words[runner]!);
    let args = words.slice(runner + 1);
    if (isPlaywright) {
      if (args[0] !== 'test') continue;
      args = args.slice(1);
    } else if (args[0] === 'run' || args[0] === 'watch') {
      args = args.slice(1);
    }
    let positional = 0;
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]!;
      if (word.startsWith('-')) {
        if (VALUE_FLAGS.has(word)) i += 1;
        continue;
      }
      if (/^\d+$/.test(word)) continue; // a stray "2" from "2>&1"
      positional += 1;
    }
    if (positional === 0) return true;
  }
  return false;
}

/** Said to a worker that tries to run the whole suite. */
export const WHOLE_SUITE_DENIED =
  'Running the whole test suite yourself is not allowed: it takes minutes and overloads the PC every ticket shares, ' +
  "which makes everyone's checks time out. Run the test files for the code you changed, e.g. `npx vitest run src/a.test.ts` " +
  '(or `cd client && npx vitest run src/x.test.ts`). When you stop, the orchestrator runs the full check in a test slot.';

/**
 * Best-effort restriction of a Claude Code tool call to the worktree.
 *
 * File tools must target paths inside it (symlinks resolved). Shell commands
 * run with the worktree as cwd; they are denied when they name a path outside
 * it (absolute or `..`), push, or reach the network or GitHub. Every other
 * tool is denied. A shell is not a sandbox: this blocks the obvious escapes,
 * it does not replace review of what the worker commits.
 */
export function guardToolUse(
  worktree: string,
  toolName: string,
  input: Record<string, unknown>,
): GuardVerdict {
  const deny = (message: string): GuardVerdict => ({ behavior: 'deny', message });

  const pathFields = PATH_TOOLS[toolName];
  if (pathFields) {
    for (const field of pathFields) {
      const value = input[field];
      if (typeof value === 'string' && !insideWorktree(worktree, value)) {
        return deny(`${toolName} ${field} "${value}" is outside the worktree`);
      }
    }
    return { behavior: 'allow' };
  }

  if (toolName === 'Bash') {
    const command = typeof input.command === 'string' ? input.command : '';
    if (BLOCKED_COMMANDS.test(command)) {
      return deny('git push, gh, curl and wget are not allowed; the orchestrator publishes your work');
    }
    if (WHOLE_REPO_FORMAT.test(command)) {
      return deny(
        'Formatting the whole repository is not allowed: reviewers reject unrelated changes. ' +
          'Format only the files you changed, e.g. `npx prettier --write src/a.ts`.',
      );
    }
    if (runsWholeSuite(command)) {
      return deny(WHOLE_SUITE_DENIED);
    }
    if (BRANCH_COMMANDS.test(command)) {
      return deny(
        'Switching branches, stashing, hard resets and worktree commands are not allowed; stay on the branch you were given. ' +
          'To bring in another branch use `git merge`; to restore files use `git checkout <ref> -- <paths>`.',
      );
    }
    for (const token of command.split(/[\s"'=<>|;&()]+/)) {
      if (token === '' || token === '/dev/null') {
        continue;
      }
      const absolute = path.isAbsolute(token) || /^[A-Za-z]:[\\/]/.test(token) || token.startsWith('~');
      const escapes = /(^|[\\/])\.\.([\\/]|$)/.test(token);
      if ((absolute || escapes) && !insideWorktree(worktree, token)) {
        return deny(`Bash path "${token}" is outside the worktree; use relative paths inside it`);
      }
    }
    return { behavior: 'allow' };
  }

  // The scout swarm: each scout's own tool calls come back through this guard.
  if (toolName === 'Agent') return { behavior: 'allow' };
  return deny(`${toolName} is not available to workers`);
}

/** Build the system prompt appended for the worker session. */
function buildSystemPrompt(
  rejectionNotes: string[],
  handoffNote?: string,
  followups: string[] = [],
  priorFailure?: PriorFailure,
  designNote?: string,
): string {
  const parts: string[] = [
    'You are a software factory worker. Your job is to solve a ticket from the local board by writing code.',
    'Your working directory is a git worktree of the repository. Stay inside it: use relative paths.',
    'Do not push, open pull requests or call GitHub; the orchestrator merges and publishes your work.',
    'You are the lead engineer. For research (where something is defined, who calls it, what an API expects), '
      + 'launch scout agents in parallel with the Agent tool rather than reading everything yourself; write the code yourself.',
    'When you are done making changes, stop; the tests will be run to verify your work.',
    'Before you stop, run quick, focused checks: `npx tsc --noEmit -p .`, `npx eslint <files you changed>` and the vitest '
      + 'files for the code you changed (`npx vitest run <paths>`). Do not run the whole suite or `npm run verify` yourself: '
      + 'it takes minutes, and the orchestrator runs it (and the browser tests for client/ changes) after you stop.',
    'Change only what the ticket needs: no reformatting or tidying of files you did not otherwise change.',
    AMBIGUITY_RULE,
    REVIEW_REQUEST_RULE,
    DESIGN_REQUEST_RULE,
  ];
  parts.push(...workerNotesSections(rejectionNotes, handoffNote, followups, priorFailure, designNote));
  return parts.join('\n');
}

/** Test-step tools config used when the caller gives none (matches `runWorker`). */
function defaultToolsConfig(): ToolsConfig {
  return {
    command_timeout_ms: 30000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build'],
    max_output_bytes: 100000,
  };
}

/**
 * Run a worker as an Agent SDK session in the worktree until tests pass, turn
 * limit, stop, or error. When the tests fail the same session is resumed with
 * the failure output, within the shared turn budget.
 */
export async function runAgentWorker(params: RunAgentWorkerParams): Promise<WorkerResult> {
  let result: WorkerResult;
  try {
    result = await runAgentWorkerSession(params);
  } catch (error) {
    params.staff?.line('status', `Error: ${errorText(error)}`);
    params.staff?.end('failed', 'error');
    throw error;
  }
  endStaffSession(params.staff, result);
  return result;
}

/** Close the staff session with how the round ended. */
function endStaffSession(staff: StaffRecorder | undefined, result: WorkerResult): void {
  if (!staff) return;
  staff.progress({ turns: result.turns, tokens: { input: result.usage.input, output: result.usage.output } });
  switch (result.outcome) {
    case 'done':
      staff.end('done', 'tests passed');
      return;
    case 'turn_limit':
      if (result.timeLimited) {
        staff.end('failed', 'time limit');
        return;
      }
      staff.line('status', 'Turn limit reached');
      staff.end('failed', 'turn limit');
      return;
    case 'stopped':
      staff.line('status', 'Stopped');
      staff.end('stopped', 'stopped');
      return;
    case 'error':
      staff.line('status', `Error: ${result.errorDetail ?? result.errorCode ?? 'unknown'}`);
      staff.end('failed', 'error');
  }
}

async function runAgentWorkerSession(params: RunAgentWorkerParams): Promise<WorkerResult> {
  const {
    issue,
    worktree,
    config,
    roleConfig,
    rejectionNotes = [],
    handoffNote,
    followups = [],
    stop,
    toolsConfig = defaultToolsConfig(),
    turnLimit = 40,
    testCommand = 'test',
  } = params;
  const runQuery = params.query ?? defaultAgentQuery;
  const modelId = resolveModelId(config, roleConfig.model);
  const systemPrompt = buildSystemPrompt(rejectionNotes, handoffNote, followups, params.priorFailure, params.designNote);

  let turns = 0;
  let sessionId: string | undefined;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let costUsd = 0;
  let testOutput = '';
  let prompt = buildUserPrompt(issue);
  const now = params.now ?? Date.now;
  const startedAt = now();
  // Time spent waiting for a test slot is the factory's, not the round's.
  let slotWaitMs = 0;
  const limitMs = params.roundLimitMinutes !== undefined ? params.roundLimitMinutes * 60_000 : undefined;
  const overTime = (): boolean => limitMs !== undefined && now() - startedAt - slotWaitMs >= limitMs;
  const changedFiles = params.changedFiles ?? (() => gitChangedFiles(worktree));

  let lastStep = 'none';
  const result = (outcome: WorkerResult['outcome'], extra: Partial<WorkerResult> = {}): WorkerResult => ({
    outcome,
    turns,
    ...(outcome === 'turn_limit' && { lastStep }),
    usage: { input, output, cacheRead, cacheWrite, costUsd },
    testOutput,
    ...extra,
  });
  const errorResult = (cause: unknown): WorkerResult => {
    const mapped = mapAgentError(cause);
    return result('error', { errorCode: mapped.code, errorDetail: mapped.message });
  };

  const timeLimit = (): WorkerResult => {
    params.staff?.line('status', `Round time limit reached (${params.roundLimitMinutes} minutes of work)`);
    return result('turn_limit', { timeLimited: true });
  };

  while (turns < turnLimit) {
    if (stop?.aborted) {
      return result('stopped');
    }
    if (overTime()) {
      return timeLimit();
    }

    const abortController = new AbortController();
    const options: Options = {
      model: modelId,
      ...agentEffortOption(modelId, roleConfig.effort),
      cwd: worktree,
      tools: params.swarm ? [...WORKER_TOOLS, 'Agent'] : WORKER_TOOLS,
      ...(params.swarm && { agents: { scout: scoutAgent(resolveModelId(config, params.swarm)) } }),
      permissionMode: 'default',
      canUseTool: async (toolName, toolInput) => {
        const verdict = guardToolUse(worktree, toolName, toolInput);
        return verdict.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : verdict;
      },
      maxTurns: turnLimit - turns,
      settingSources: [],
      // No auto-memory: a worktree's memory folder is the main project's, shared with the owner's sessions.
      settings: { autoMemoryEnabled: false },
      systemPrompt: { type: 'preset', preset: 'claude_code', append: systemPrompt },
      env: buildAgentEnv(config.proxyUrl, config.auth, params.env, 'engineer'),
      abortController,
      ...(sessionId && { resume: sessionId }),
    };

    // One assistant message per API call carries a distinct message id; a
    // streamed turn may split into several messages with the same id.
    const turnIds = new Set<string>();
    let finished: Extract<SDKMessage, { type: 'result' }> | undefined;
    let sessionError: string | undefined;
    let stoppedMidRun = false;
    let overTimeMidRun = false;

    try {
      for await (const message of runQuery({ prompt, options })) {
        params.onActivity?.();
        for (const line of staffLinesFromAgentMessage(message, worktree)) params.staff?.line(line.kind, line.text);
        sessionError ??= agentMessageError(message);
        sessionId = ('session_id' in message ? message.session_id : undefined) ?? sessionId;
        if (message.type === 'assistant') {
          const content: unknown = message.message.content;
          for (const block of Array.isArray(content) ? (content as { type: string; name?: string }[]) : []) {
            if (block.type === 'tool_use' && block.name) lastStep = block.name;
          }
        }
        if (message.type === 'assistant' && !turnIds.has(message.message.id)) {
          // A new turn is starting; the previous one (and its tool calls) is complete.
          if (stop?.aborted) {
            stoppedMidRun = true;
            abortController.abort();
            break;
          }
          if (overTime()) {
            overTimeMidRun = true;
            abortController.abort();
            break;
          }
          turnIds.add(message.message.id);
          params.staff?.progress({ turns: turns + turnIds.size });
        } else if (message.type === 'result') {
          finished = message;
        }
      }
    } catch (error) {
      turns += turnIds.size;
      if (stop?.aborted) {
        return result('stopped');
      }
      // Claude Code throws when a resumed session runs out of turns; that is the
      // ladder's turn limit (escalate), not a provider failure.
      if (/maximum number of turns/i.test(errorText(error))) {
        return result('turn_limit');
      }
      return errorResult(sessionError ?? error);
    }

    turns += Math.max(1, turnIds.size);
    if (stoppedMidRun) {
      return result('stopped');
    }
    if (overTimeMidRun) {
      return timeLimit();
    }
    if (!finished) {
      return errorResult(sessionError ?? 'no result');
    }

    const usage = resultUsage(finished);
    input += usage.input;
    output += usage.output;
    const cache = resultCacheUsage(finished);
    cacheRead += cache.cacheRead;
    cacheWrite += cache.cacheWrite;
    costUsd += cache.costUsd;
    params.staff?.progress({ turns, tokens: { input, output } });

    if (finished.subtype === 'error_max_turns') {
      return result('turn_limit');
    }
    if (finished.subtype !== 'success' || finished.is_error) {
      const detail = finished.subtype === 'success' ? finished.result : finished.errors.join('; ');
      return errorResult(sessionError ?? detail);
    }

    // The model says it is done: run the tests to verify.
    // Without blocking: the verify takes minutes, and every other ticket runs in this process.
    const attempt = async (exclusive: boolean): Promise<{ ok: boolean; output: string }> => {
      let waitingSince: number | undefined;
      try {
        const output = await withCheckSlot(
          async () => {
            await params.beforeCheck?.();
            return executeToolAsync(
              { name: 'run_command', input: { command: testCommand } },
              worktree,
              verifyToolsConfig(toolsConfig, testCommand),
            );
          },
          ({ running }) => {
            waitingSince = now();
            params.staff?.line('status', exclusive ? `Waiting to run the tests alone (${running} checks running)` : `Waiting for a test slot (${running} checks running)`);
          },
          () => {
            if (waitingSince !== undefined) slotWaitMs += now() - waitingSince;
            params.staff?.line('status', `Running the full tests (${testCommand})${exclusive ? ' alone' : ''}`);
          },
          params.issue.number,
          { exclusive },
        );
        return { ok: true, output };
      } catch (error) {
        return { ok: false, output: error instanceof ToolError ? error.message : String(error) };
      }
    };
    let check = await attempt(false);
    let reranAlone = false;
    if (!check.ok && loadOnlyFailure(check.output, await changedFiles())) {
      // Timeouts in code this ticket never touched: the PC was busy. Run it again with the PC to itself.
      reranAlone = true;
      params.staff?.line('status', 'Tests failed only on load timeouts in code this ticket did not change; running them again alone');
      check = await attempt(true);
    }
    if (check.ok) {
      testOutput = reranAlone ? `(re-run alone: the first run failed on load timeouts)\n${check.output}` : check.output;
      params.staff?.line('test', `Tests passed${reranAlone ? ' (re-run alone)' : ''}
${outputTail(testOutput)}`.trim());
      return result('done', { commitSha: '' });
    }
    testOutput = check.output;
    params.staff?.line('test', `Tests failed
${outputTail(testOutput)}`.trim());
    if (loadOnlyFailure(testOutput, await changedFiles())) {
      params.staff?.line('status', "Failed on load timeouts again, not on this ticket's code");
      prompt = `${LOAD_FAILURE_PROMPT}\n\nTest output:\n${testOutput}`;
    } else {
      prompt = `Test command failed:\n${testOutput}\nPlease try again or make further changes.`;
    }
  }

  return result('turn_limit');
}

/** Said to the worker when the full check failed twice on load timeouts in code it did not change. */
export const LOAD_FAILURE_PROMPT =
  'The full check failed again, but only on timeouts in tests this ticket did not change: the PC was busy, ' +
  'this is a factory problem and not your code. Do not investigate or work around it (no test, config or tooling ' +
  'changes for it). If your change is complete, stop now and the check runs again; otherwise finish the ticket and stop.';

const execFileAsync = promisify(execFile);

/** Files changed on this branch since it left main, committed or not; empty when git cannot tell. */
async function gitChangedFiles(worktree: string): Promise<string[]> {
  try {
    const { stdout: base } = await execFileAsync('git', ['merge-base', 'HEAD', 'main'], { cwd: worktree });
    const { stdout } = await execFileAsync('git', ['diff', '--name-only', base.trim()], { cwd: worktree });
    return stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  } catch {
    return [];
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The end of a test run's output, where the summary and failures are. */
function outputTail(text: string, max = 1500): string {
  return text.length > max ? `…${text.slice(-max)}` : text;
}

/** Tools the plan writer may use: read the repository, change nothing. */
export const PLANNER_TOOLS = ['Read', 'Glob', 'Grep'];

export interface RunAgentPlannerParams {
  worktree: string;
  config: ClaudeAgentConfig;
  roleConfig: RoleAssignment;
  system: string;
  prompt: string;
  /** Turns to read files before answering (default `DEFAULT_PLANNER_MAX_TURNS`). */
  maxTurns?: number;
  /** The staff board session for the plan writer; ended here. */
  staff?: StaffRecorder;
  query?: AgentQuery;
  env?: NodeJS.ProcessEnv;
}

/**
 * Write a plan in a short read-only Claude Code session in the worktree: it can open,
 * search and list files (inside the worktree) so the plan names real files and
 * functions, but cannot change anything. Returns the plan text; throws on failure.
 */
export async function runAgentPlanner(params: RunAgentPlannerParams): Promise<string> {
  try {
    const plan = await runAgentPlannerSession(params);
    params.staff?.end('done', 'plan written');
    return plan;
  } catch (error) {
    params.staff?.line('status', `Error: ${errorText(error)}`);
    params.staff?.end('failed', 'error');
    throw error;
  }
}

async function runAgentPlannerSession(params: RunAgentPlannerParams): Promise<string> {
  const { worktree, config, roleConfig } = params;
  const runQuery = params.query ?? defaultAgentQuery;
  const modelId = resolveModelId(config, roleConfig.model);
  const options: Options = {
    model: modelId,
    ...agentEffortOption(modelId, roleConfig.effort),
    cwd: worktree,
    tools: PLANNER_TOOLS,
    permissionMode: 'default',
    canUseTool: async (toolName, toolInput) => {
      if (!PLANNER_TOOLS.includes(toolName)) return { behavior: 'deny', message: `${toolName} is not available while planning` };
      const verdict = guardToolUse(worktree, toolName, toolInput);
      return verdict.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : verdict;
    },
    maxTurns: params.maxTurns ?? DEFAULT_PLANNER_MAX_TURNS,
    settingSources: [],
    settings: { autoMemoryEnabled: false },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: params.system },
    env: buildAgentEnv(config.proxyUrl, config.auth, params.env, 'planner'),
  };
  let finished: Extract<SDKMessage, { type: 'result' }> | undefined;
  let sessionError: string | undefined;
  const turnIds = new Set<string>();
  for await (const message of runQuery({ prompt: params.prompt, options })) {
    sessionError ??= agentMessageError(message);
    for (const line of staffLinesFromAgentMessage(message, worktree)) params.staff?.line(line.kind, line.text);
    if (message.type === 'assistant' && !turnIds.has(message.message.id)) {
      turnIds.add(message.message.id);
      params.staff?.progress({ turns: turnIds.size });
    }
    if (message.type === 'result') {
      finished = message;
      params.staff?.progress({ tokens: resultUsage(message) });
    }
  }
  if (!finished || finished.subtype !== 'success' || finished.is_error) {
    const detail = finished && finished.subtype === 'success' ? finished.result : sessionError ?? 'no result';
    throw mapAgentError(sessionError ?? detail);
  }
  return finished.result.trim();
}

/**
 * The scout: a fast, read-only helper on the swarm model. The lead engineer launches several
 * at once to map code (AST and structure), scan with grep, and read API docs and types, then
 * writes the code itself.
 */
export function scoutAgent(model: string): { description: string; prompt: string; tools: string[]; model: string } {
  return {
    description:
      'Fast read-only scout for parallel research: map a module (exports, types, call sites), grep scans across the repo, ' +
      'read API docs and type definitions. Launch several at once for independent questions. Never edits files.',
    prompt:
      'You are a scout for the lead engineer. Answer the question you were given from the code in this worktree: ' +
      'use Glob, Grep and Read (and read-only Bash such as `git log` or `npx tsc --noEmit`). Do not change any file. ' +
      'Reply with a short, factual summary: file paths with line numbers, signatures, and what you found or did not find.',
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    model,
  };
}
