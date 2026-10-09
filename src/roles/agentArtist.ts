/**
 * Artist agent on Claude Agent SDK: a short session that designs the mock-up, diagram or layout
 * a worker asked for (`.genesis-design/request.json`) as greybox SVG or HTML. The models do not
 * generate images, so the artist writes markup.
 *
 * The session may Read, Glob and Grep the worktree and Write only inside its own output folder
 * (under the state dir, outside the worktree). No Bash. Same Headroom env as every other agent
 * session. Returns the summary and the files; throws on failure or an unreadable reply, and the
 * runner then goes on without a design.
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
import { guardToolUse } from './agentWorker.js';
import { insideDir } from './agentQa.js';

/** Most turns an artist session may take. */
export const ARTIST_MAX_TURNS = 20;

/** The artist's tools: read-only, plus Write inside its output folder. */
export const ARTIST_TOOLS = ['Read', 'Glob', 'Grep', 'Write'];

export interface ArtistResult {
  summary: string;
  /** File names (relative to the output folder) the artist says it wrote. */
  files: string[];
}

export interface ArtistPromptInput {
  title: string;
  need: string;
  why: string;
  outputDir: string;
}

export interface RunAgentArtistParams {
  /** The requesting worker's worktree: readable for context, never written. */
  worktree: string;
  config: ClaudeAgentConfig;
  /** `roles.artist`. */
  roleConfig: RoleAssignment;
  system: string;
  prompt: string;
  /** Where the design goes: the only place the artist may write; also its working directory. */
  outputDir: string;
  maxTurns?: number;
  staff?: StaffRecorder;
  query?: AgentQuery;
  env?: NodeJS.ProcessEnv;
}

/** System prompt: what the artist is, and what it may not do. */
export function artistSystem(): string {
  return [
    'You are the artist. A worker asked you to design something visual; you design it as SVG or HTML, because you cannot generate images.',
    'Greybox only: plain blocks, boxes, lines and labelled figures in a neutral grey palette with one accent colour. No painterly art, gradients, photos or decoration.',
    'You can read the repository for context. You cannot change code, and you write only into your output folder.',
    'Write self-contained files (svg, html, png or md; no external assets or scripts from the network).',
    'Reply with a single JSON object and nothing else: {"summary":"...","files":["design.svg"]}.',
    'summary: what the design shows and how to read it. files: the file names you wrote.',
  ].join('\n');
}

/** Task prompt: the worker's request and where to write. */
export function artistPrompt(input: ArtistPromptInput): string {
  return [
    `Design request: ${input.title}`,
    '',
    `What is needed: ${input.need}`,
    input.why ? `Why: ${input.why}` : '',
    '',
    `Write the design files into ${input.outputDir} (at most 10 files, 5 MB each) and list their names in "files".`,
  ].join('\n');
}

/** Parse the artist's reply; undefined when it is not a result. */
export function parseArtistResult(text: string): ArtistResult | undefined {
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
  if (typeof fields.summary !== 'string') return undefined;
  const files = Array.isArray(fields.files) ? fields.files.filter((v): v is string => typeof v === 'string') : [];
  return { summary: fields.summary.trim(), files };
}

/** Design what a worker asked for; throws on failure or an unreadable reply. */
export async function runAgentArtist(params: RunAgentArtistParams): Promise<ArtistResult> {
  try {
    const reply = await runSession(params);
    const parsed = parseArtistResult(reply);
    if (!parsed) throw new Error('The artist did not reply with a result');
    return parsed;
  } catch (error) {
    params.staff?.line('status', `Error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

async function runSession(params: RunAgentArtistParams): Promise<string> {
  const { worktree, config, roleConfig, outputDir } = params;
  const runQuery = params.query ?? defaultAgentQuery;
  const modelId = resolveModelId(config, roleConfig.model);
  const options: Options = {
    model: modelId,
    ...agentEffortOption(modelId, roleConfig.effort),
    cwd: outputDir,
    tools: ARTIST_TOOLS,
    permissionMode: 'default',
    canUseTool: async (toolName, toolInput) => {
      if (!ARTIST_TOOLS.includes(toolName)) return { behavior: 'deny', message: `${toolName} is not available to the artist` };
      if (toolName === 'Write') {
        const target = toolInput.file_path;
        if (typeof target !== 'string' || !insideDir(outputDir, outputDir, target)) {
          return { behavior: 'deny', message: `The artist may only write inside ${outputDir}` };
        }
        return { behavior: 'allow', updatedInput: toolInput };
      }
      const verdict = guardToolUse(worktree, toolName, toolInput);
      return verdict.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : verdict;
    },
    maxTurns: params.maxTurns ?? ARTIST_MAX_TURNS,
    settingSources: [],
    // No auto-memory: keep the project's memory folder out of this short session.
    settings: { autoMemoryEnabled: false },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: params.system },
    env: buildAgentEnv(config.proxyUrl, config.auth, params.env, 'artist'),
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
  return finished.result.trim();
}
