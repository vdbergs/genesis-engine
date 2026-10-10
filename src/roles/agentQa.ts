/**
 * The QA agent on the Claude Agent SDK: after the critic approves, a short session in the
 * ticket's worktree checks the change in the running app before it merges. A UI change is
 * checked in the browser: the QA step starts the app in fixture mode (no backend), stops it
 * when QA ends, and the agent drives it with Playwright, saving screenshots to the ticket's QA folder
 * (`.state/qa/<ticket>/`). Any other change is exercised through the CLI or an endpoint.
 *
 * The session is read-only: Read, Glob, Grep, Write inside the screenshot folder only, and
 * Bash for a short list of commands (Playwright, the CLI). Same Headroom env as
 * every other agent session. Returns the verdict; throws on failure or an unreadable reply, and
 * the runner then goes ahead without QA.
 */

import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RoleAssignment } from '../config/types.js';
import {
  agentEffortOption,
  agentMessageError,
  buildAgentEnv,
  defaultAgentQuery,
  mapAgentError,
  resolveModelId,
  resultUsage,
  type AgentQuery,
  type ClaudeAgentConfig,
} from '../providers/claude-agent.js';
import { staffLinesFromAgentMessage } from '../staff/agentLines.js';
import type { StaffRecorder } from '../staff/index.js';
import { guardToolUse } from './agentWorker.js';
import { QA_VIEWPORTS, type QaApp } from './qaApp.js';

/** Most turns a QA session may take. */
export const QA_MAX_TURNS = 40;

/** The QA agent's tools: read-only, plus Write for screenshots/scripts in its folder and Bash. */
export const QA_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Bash'];

/**
 * The only shell commands QA may run: start the app in fixture mode, Playwright, and the
 * Genesis CLI. No pipes, chaining, redirects or substitution, so nothing else can ride along.
 */
// eslint-disable-next-line no-control-regex -- control characters (newlines) are exactly what must be excluded
const QA_COMMAND =/^ *(npx playwright [^;&|<>`$\x00-\x1f\x7f]*|npx tsx src\/cli\.ts( [^;&|<>`$\x00-\x1f\x7f]*)?|node dist\/cli[^;&|<>`$\x00-\x1f\x7f]*|npx vitest run( [\w./-]+\.test\.tsx?)+) *$/;

/** The scripts' parse check: PowerShell's Parser on one .ps1 file, nothing else in the command. */
const QA_PARSE_CHECK = /^ *powershell -NoProfile -Command "\[System\.Management\.Automation\.Language\.Parser\]::ParseFile\('[\w./\\-]+\.ps1', ?\[ref\]\$null, ?\[ref\]\$(null|errors|errs)\)" *$/;

/** Starting a dev server is the QA step's job; one the agent starts would be left running. */
const START_APP = /(^|[ /\\])(npm run dev|vite)( |$)/;

export interface QaResult {
  verdict: 'pass' | 'fail';
  notes: string[];
  /** Screenshot paths and report files, for the ticket comment. */
  files: string[];
}

export interface QaPromptInput {
  title: string;
  body: string;
  /** The change under test, as a unified diff. */
  diff: string;
  /** Whether the change touches the UI: picks the browser path or the CLI/endpoint path. */
  ui: boolean;
  screenshotDir: string;
  /** What the pipeline already has for a non-UI change: the passing full check and the verdicts. */
  evidence?: QaEvidence;
}

/** Evidence QA gets for a change with no web view part. */
export interface QaEvidence {
  /** The worker's full check output (already tail-trimmed). */
  verify: string;
  reviewer: string[];
  critic: string[];
}

export interface RunAgentQaParams {
  worktree: string;
  config: ClaudeAgentConfig;
  /** `roles.qa`. */
  roleConfig: RoleAssignment;
  system: string;
  prompt: string;
  /** Where screenshots go: the only place QA may write. */
  screenshotDir: string;
  maxTurns?: number;
  /** QA's staff board session: what it does and says. Ended by the caller with the verdict. */
  staff?: StaffRecorder;
  /** Starts the app for a UI check; QA stops it when the check ends. */
  startApp?: () => Promise<QaApp | undefined>;
  query?: AgentQuery;
  env?: NodeJS.ProcessEnv;
}

/** The system prompt: what QA is, and what it may not do. */
export function qaSystem(): string {
  return [
    'You are QA. The reviewer and critic approved a change; you check that it works in the running app before it merges.',
    'You cannot change code. You can read files, run the few allowed commands, and write only into the screenshot folder.',
    'Reply with a single JSON object and nothing else: {"verdict":"pass"|"fail","notes":["..."],"files":["..."]}.',
    'notes: what you checked, and for a fail what is wrong and how to reproduce it. files: the screenshots or reports you saved.',
    'Fail only for a real defect in what the ticket asks for. For a UI change you must save real screenshots and list them in files; without screenshots the result is a fail, so if you cannot run the app say so in notes and fail.',
    'For a change with no web view part, fail only for a defect you can name (a failing test, a wrong behaviour, a criterion not met) and start each such note with `defect: `. Never fail because you could not run or verify something: pass and say in notes what you could not check, for the owner.',
    'When the ticket names a reference picture or an approved plan with a table, compare your screenshots with it item by item. For every row that does not match, add a note that starts with `mismatch: "<the row>"` and says what you saw, and fail.',
  ].join('\n');
}

/** Why a QA result cannot stand: a UI change with no screenshots, or a mismatch against the reference table. */
export function checkQaEvidence(result: QaResult, input: { ui: boolean }): string[] {
  const reasons: string[] = [];
  if (input.ui && !result.files.some((f) => /\.png$/i.test(f))) {
    reasons.push('No screenshots: a change to the web view needs QA screenshots of the running app (1280x720 and phone size).');
  }
  for (const note of result.notes) {
    if (/^\s*mismatch:/i.test(note)) reasons.push(`Does not match the approved plan: ${note.replace(/^\s*mismatch:\s*/i, '')}`);
  }
  return reasons;
}

/**
 * A non-UI fail whose notes name no defect (none starts `defect:`) only says QA could not run or
 * verify something: that is a pass with the notes kept for the owner. UI results are untouched.
 */
export function softenQaFail(result: QaResult, input: { ui: boolean }): QaResult {
  if (input.ui || result.verdict !== 'fail') return result;
  if (result.notes.some((n) => /^\s*defect:/i.test(n) || /^\s*mismatch:/i.test(n))) return result;
  if (!result.notes.some((n) => /could not|couldn't|cannot|can't|unable|not able|no access|refused|denied|sandbox/i.test(n))) return result;
  return { ...result, verdict: 'pass', notes: result.notes.map((n) => `not verified: ${n}`) };
}

/** The task prompt: the UI path (Playwright in fixture mode) or the non-UI path (CLI or endpoint). */
export function qaPrompt(input: QaPromptInput): string {
  const how = input.ui
    ? [
        'This change touches the UI. The app is already running in fixture mode (no backend is needed); do not start it, `npm run dev` and `vite` are refused. Drive it with Playwright (`npx playwright ...`) at the URL given below, or say in "notes" that the app could not be started.',
        `Save .png screenshots of what the ticket changes into ${input.screenshotDir} at ${QA_VIEWPORTS.desktop} and at phone size (${QA_VIEWPORTS.phone}), and list their paths in "files". No screenshots means a fail.`,
        ...(/docs\/visual\/[\w./-]+\.png|approved plan/i.test(input.body)
          ? ['The ticket names a reference picture or approved plan: read the reference and compare the screenshots with each row of the ticket\'s table; a row that differs is a `mismatch: "<row>"` note.']
          : []),
      ]
    : [
        'This change does not touch the UI. Judge it from the evidence below, and where useful run read-only checks: `npx vitest run <the changed test files>` (file paths only, never the whole suite), `node dist/cli.js ...`, and for .ps1 scripts the parse check `powershell -NoProfile -Command "[System.Management.Automation.Language.Parser]::ParseFile(\'<file>.ps1\', [ref]$null, [ref]$null)"`. Say what you ran and saw in "notes".',
        'Fail only for a defect you can name (a failing test, a wrong behaviour, a criterion not met) and start each such note with `defect: `. Never fail because you could not run or verify something: pass and say in "notes" what you could not check.',
        ...(input.evidence
          ? [
              '',
              'The worker\'s full check (passed):',
              input.evidence.verify || '(no output)',
              ...(input.evidence.reviewer.length > 0 ? ['', 'Reviewer verdict notes:', ...input.evidence.reviewer.map((n) => `- ${n}`)] : []),
              ...(input.evidence.critic.length > 0 ? ['', 'Critic verdict notes:', ...input.evidence.critic.map((n) => `- ${n}`)] : []),
              '',
            ]
          : []),
        `If you save any output, write it into ${input.screenshotDir} and list the paths in "files".`,
      ];
  return [`Ticket: ${input.title}`, '', input.body, '', ...how, '', 'The change:', input.diff].join('\n');
}

/** Parse QA's reply; undefined when it is not a verdict. */
export function parseQaResult(text: string): QaResult | undefined {
  const json = text.match(/\{[\s\S]*\}/);
  if (!json) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json[0]);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const fields = parsed as Record<string, unknown>;
  if (fields.verdict !== 'pass' && fields.verdict !== 'fail') return undefined;
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  return { verdict: fields.verdict, notes: strings(fields.notes), files: strings(fields.files) };
}

/** Whether `target` is inside `dir` (resolved against `base`). */
export function insideDir(base: string, dir: string, target: string): boolean {
  const relative = path.relative(path.resolve(base, dir), path.resolve(base, target));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Check the change in a QA session in the worktree; throws on failure or an unreadable reply. */
export async function runAgentQa(params: RunAgentQaParams): Promise<QaResult> {
  let app: QaApp | undefined;
  try {
    app = await params.startApp?.();
    const reply = await runSession(params, app?.url);
    const parsed = parseQaResult(reply);
    if (!parsed) throw new Error('QA did not reply with a verdict');
    return parsed;
  } catch (error) {
    params.staff?.line('status', `Error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  } finally {
    app?.stop();
  }
}

async function runSession(params: RunAgentQaParams, appUrl?: string): Promise<string> {
  const { worktree, config, roleConfig, screenshotDir } = params;
  const runQuery = params.query ?? defaultAgentQuery;
  const modelId = resolveModelId(config, roleConfig.model);
  const options: Options = {
    model: modelId,
    ...agentEffortOption(modelId, roleConfig.effort),
    cwd: worktree,
    tools: QA_TOOLS,
    permissionMode: 'default',
    canUseTool: async (toolName, toolInput) => {
      if (!QA_TOOLS.includes(toolName)) return { behavior: 'deny', message: `${toolName} is not available to QA` };
      if (toolName === 'Write') {
        const target = toolInput.file_path;
        if (typeof target !== 'string' || !insideDir(worktree, screenshotDir, target)) {
          return { behavior: 'deny', message: `QA may only write inside ${screenshotDir}` };
        }
        return { behavior: 'allow', updatedInput: toolInput };
      }
      if (toolName === 'Bash') {
        const command = typeof toolInput.command === 'string' ? toolInput.command : '';
        if (START_APP.test(command)) {
          return { behavior: 'deny', message: 'The app is already running; do not start it (no npm run dev or vite)' };
        }
        if (!QA_COMMAND.test(command) && !QA_PARSE_CHECK.test(command)) {
          return { behavior: 'deny', message: 'QA may only run Playwright, the Genesis CLI, `npx vitest run <test files>` or the PowerShell parse check' };
        }
        return { behavior: 'allow', updatedInput: toolInput };
      }
      const verdict = guardToolUse(worktree, toolName, toolInput);
      return verdict.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : verdict;
    },
    maxTurns: params.maxTurns ?? QA_MAX_TURNS,
    settingSources: [],
    // No auto-memory: a worktree's memory folder is the main project's, shared with the owner's sessions.
    settings: { autoMemoryEnabled: false },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: params.system },
    env: buildAgentEnv(config.proxyUrl, config.auth, params.env, 'qa'),
  };
  let finished: Extract<SDKMessage, { type: 'result' }> | undefined;
  let sessionError: string | undefined;
  const turnIds = new Set<string>();
  for await (const message of runQuery({ prompt: appUrl ? `The app is already running at ${appUrl}.\n\n${params.prompt}` : params.prompt, options })) {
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
    const detail = finished && finished.subtype === 'success' ? finished.result : sessionError ?? finished?.subtype ?? 'no result';
    throw mapAgentError(sessionError ?? detail);
  }
  return finished.result.trim();
}
