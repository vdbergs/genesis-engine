/**
 * The plan reviewer on the Claude Agent SDK: a short read-only Claude Code session in the
 * ticket's worktree (Read, Glob, Grep), so it checks the files and functions a plan names
 * itself instead of asking anyone to "confirm X exists". Same tool guard and Headroom env as
 * the plan writer (runAgentPlanner in agentWorker.ts). Returns the reviewer's reply (the JSON
 * verdict, parsed by `parsePlanVerdict` in plan.ts); throws on failure, and `reviewPlan` then
 * falls back to a single call.
 */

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
import { guardToolUse, PLANNER_TOOLS } from './agentWorker.js';
import { PLAN_REVIEWER_MAX_TURNS, parsePlanVerdict } from './plan.js';

export interface RunAgentPlanReviewerParams {
  worktree: string;
  config: ClaudeAgentConfig;
  /** `roles.plan_reviewer` (or `roles.reviewer`). */
  roleConfig: RoleAssignment;
  system: string;
  prompt: string;
  /** Turn limit (default {@link PLAN_REVIEWER_MAX_TURNS}). */
  maxTurns?: number;
  /**
   * The plan reviewer's staff board session: what it reads and says. Not ended here: the
   * caller ends it with the verdict (issueRunner's onVerdict), or as failed on an error.
   */
  staff?: StaffRecorder;
  query?: AgentQuery;
  env?: NodeJS.ProcessEnv;
}

/**
 * A rejection with no notes, or after 0 turns (nothing read), is an error and not a verdict: on
 * 2026-10-09 the reviewer rejected #465's plan that way twice. Returns why, or undefined when the
 * reply is a usable verdict.
 */
function replyError(reply: string, turns: number): string | undefined {
  const json = reply.match(/\{[\s\S]*\}/);
  let fields: { verdict?: unknown; notes?: unknown } = {};
  try {
    if (json) fields = JSON.parse(json[0]) as typeof fields;
  } catch {
    // Not JSON: judged below.
  }
  const notes = Array.isArray(fields.notes) ? fields.notes.filter((n) => typeof n === 'string' && n.trim()) : [];
  const rejects = fields.verdict === 'reject' || parsePlanVerdict(reply) === undefined;
  if (!rejects) return undefined;
  if (turns === 0) return 'the plan reviewer rejected the plan after 0 turns (it read nothing)';
  if (fields.verdict === 'reject' && notes.length === 0) return 'the plan reviewer rejected the plan with no notes';
  return undefined;
}

/**
 * Review a plan in a read-only session in the worktree; returns the reply text. A rejection with
 * no notes, or after 0 turns, is retried once; if that fails too the plan goes ahead: the reply
 * is an approval with a warning, and the error is recorded on the staff board for the Foreman.
 */
export async function runAgentPlanReviewer(params: RunAgentPlanReviewerParams): Promise<string> {
  try {
    let run = await runSession(params);
    let error = replyError(run.reply, run.turns);
    if (!error) return run.reply;
    params.staff?.line('status', `Error: ${error}; reviewing again`);
    run = await runSession(params);
    error = replyError(run.reply, run.turns);
    if (!error) return run.reply;
    params.staff?.line('status', `Error: ${error} twice; going ahead with the plan`);
    return JSON.stringify({
      verdict: 'approve',
      notes: [],
      followups: [`Warning: the plan review failed (${error}) twice, so this plan was not reviewed.`],
    });
  } catch (error) {
    params.staff?.line('status', `Error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

async function runSession(params: RunAgentPlanReviewerParams): Promise<{ reply: string; turns: number }> {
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
      if (!PLANNER_TOOLS.includes(toolName)) return { behavior: 'deny', message: `${toolName} is not available while reviewing a plan` };
      const verdict = guardToolUse(worktree, toolName, toolInput);
      return verdict.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : verdict;
    },
    maxTurns: params.maxTurns ?? PLAN_REVIEWER_MAX_TURNS,
    settingSources: [],
    // No auto-memory: a worktree's memory folder is the main project's, shared with the owner's sessions.
    settings: { autoMemoryEnabled: false },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: params.system },
    env: buildAgentEnv(config.proxyUrl, config.auth, params.env, 'plan_reviewer'),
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
    const detail = finished && finished.subtype === 'success' ? finished.result : sessionError ?? finished?.subtype ?? 'no result';
    throw mapAgentError(sessionError ?? detail);
  }
  return { reply: finished.result.trim(), turns: turnIds.size };
}
