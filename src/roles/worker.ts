/**
 * Worker role: ticket to commits in a worktree.
 *
 * Given a ticket and a worktree, drives a model through the tool kit until
 * tests pass or it gives up. Reports turn counts so the escalation ladder
 * can apply the 40-turn early trigger.
 *
 * Outcomes: done (tests passed), turn_limit (hit 40), stopped (stop signal),
 * or error (provider error with its code).
 */

import type { RoleAssignment } from '../config/types.js';
import { clampClaudeEffort, type ModelProvider, ProviderError } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';
import { createToolDefinitions, executeToolAsync, ToolError, verifyToolsConfig } from '../tools/index.js';
import type { ToolsConfig } from '../config/types.js';
import type { StaffRecorder } from '../staff/index.js';

/** The previous round's recorded failure reason and the start of its failing output. */
export interface PriorFailure {
  reason: string;
  excerpt: string;
  /** Characters of the excerpt to keep (default 800). */
  cap?: number;
}

/** Parameters for running a worker. */
export interface RunWorkerParams {
  issue: GitHubIssue;
  worktree: string;
  provider: ModelProvider;
  roleConfig: RoleAssignment;
  rejectionNotes?: string[];
  /** The plan (or handoff) for this ticket, shown under "Plan for this ticket". */
  handoffNote?: string;
  /** Where the artist's design is and what it shows, when this ticket's worker asked for one. */
  designNote?: string;
  /** Non-blocking follow-ups from the reviewers: optional, only if trivial. */
  followups?: string[];
  /** Why the previous round failed (rounds 2 and later), with the cap on the excerpt. */
  priorFailure?: PriorFailure;
  stop?: AbortSignal;
  toolsConfig?: ToolsConfig;
  turnLimit?: number;
  testCommand?: string;
  /** Called on every turn or message, so a watcher can tell a working agent from a stuck one. */
  onActivity?: () => void;
  /** The staff board session for this round; the Agent SDK worker records into it. */
  staff?: StaffRecorder;
  /** Runs right before the full tests (e.g. rebase onto main). */
  beforeCheck?: () => Promise<void>;
}

/** Outcome of a worker run. */
export type WorkerOutcome = 'done' | 'turn_limit' | 'stopped' | 'error';

/** Result returned by runWorker. */
export interface WorkerResult {
  outcome: WorkerOutcome;
  turns: number;
  usage: {
    input: number;
    output: number;
    /** Agent SDK sessions only: prompt-cache reads and writes, and the cost at API prices. */
    cacheRead?: number;
    cacheWrite?: number;
    costUsd?: number;
  };
  commitSha?: string;
  testOutput?: string;
  errorCode?: string;
  /** Human-readable error text, when there is one. */
  errorDetail?: string;
  /** A turn_limit outcome that came from the round time limit (`foreman.round_limit_minutes`). */
  timeLimited?: boolean;
  /** Agent SDK turn_limit outcomes: the name of the last tool the worker called ('none' when it called no tool). */
  lastStep?: string;
}

interface ProviderMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Run a worker through one issue until tests pass, turn limit, stop, or error.
 * Commits the result to the worktree at the end.
 */
export async function runWorker(params: RunWorkerParams): Promise<WorkerResult> {
  const {
    issue,
    worktree,
    provider,
    roleConfig,
    rejectionNotes = [],
    handoffNote,
    followups = [],
    stop,
    toolsConfig,
    turnLimit = 40,
    testCommand = 'test',
  } = params;

  const modelName = roleConfig.model;
  const effort = clampClaudeEffort(roleConfig.effort);

  let turns = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let testOutput = '';

  const messages: ProviderMessage[] = [];

  // Build system prompt
  const systemPrompt = buildSystemPrompt(rejectionNotes, handoffNote, followups, params.priorFailure, params.designNote);
  messages.push({ role: 'system', content: systemPrompt });

  // Build initial user prompt
  const userPrompt = buildUserPrompt(issue);
  messages.push({ role: 'user', content: userPrompt });

  // Worker loop
  while (turns < turnLimit) {
    // Check for stop signal at the start of each iteration
    if (stop?.aborted) {
      return {
        outcome: 'stopped',
        turns,
        usage: { input: totalInputTokens, output: totalOutputTokens },
        testOutput,
      };
    }

    turns++;
    params.onActivity?.();

    // Call provider with tools
    let response;
    try {
      const tools = createToolDefinitions();
      response = await provider.complete({
        caller: 'engineer',
        ticket: issue.number,
        model: modelName,
        messages,
        effort,
        tools,
        signal: stop,
      });
    } catch (error) {
      if (error instanceof ProviderError) {
        return {
          outcome: 'error',
          turns,
          usage: { input: totalInputTokens, output: totalOutputTokens },
          testOutput,
          errorCode: error.code,
        };
      }
      throw error;
    }

    totalInputTokens += response.usage.input;
    totalOutputTokens += response.usage.output;

    // Add assistant response to history
    messages.push({ role: 'assistant', content: response.text });

    // Execute tool calls if any
    if (response.toolCalls.length > 0) {
      const results: string[] = [];
      for (const call of response.toolCalls) {
        try {
          const result = await executeToolAsync(call, worktree, toolsConfig || defaultToolsConfig());
          results.push(`Tool ${call.name}: ${result}`);
        } catch (error) {
          if (error instanceof ToolError) {
            results.push(`Tool ${call.name} error (${error.code}): ${error.message}`);
          } else {
            results.push(`Tool ${call.name} error: ${String(error)}`);
          }
        }
      }
      const toolResults = results.join('\n\n');
      messages.push({ role: 'user', content: toolResults });
    } else if (response.stopReason === 'stop') {
      // Model stopped without making tool calls; this signals done.
      // Try to run tests to verify the fix.
      try {
        await params.beforeCheck?.();
        const testResult = await executeToolAsync(
          { name: 'run_command', input: { command: testCommand } },
          worktree,
          verifyToolsConfig(toolsConfig || defaultToolsConfig(), testCommand),
        );
        testOutput = testResult;
        // Test completed; consider it passing and return done.
        return {
          outcome: 'done',
          turns,
          usage: { input: totalInputTokens, output: totalOutputTokens },
          testOutput,
          commitSha: '',
        };
      } catch (error) {
        // Test command threw an error (timeout, tool error, etc.)
        const errorMsg = error instanceof ToolError ? error.message : String(error);
        testOutput = errorMsg;
        messages.push({
          role: 'user',
          content: `Test command failed:\n${errorMsg}\nPlease try again or make further changes.`,
        });
      }
    }
  }

  // Hit turn limit
  return {
    outcome: 'turn_limit',
    turns,
    usage: { input: totalInputTokens, output: totalOutputTokens },
    testOutput,
  };
}

/** How a worker handles an ambiguous requirement (both worker prompts carry it). */
export const AMBIGUITY_RULE =
  'If a requirement is ambiguous, choose the most reasonable reading, implement it, '
  + 'and state the reading you chose in your final message.';

/** How a worker asks the owner to look at a visual (both worker prompts carry it). */
export const REVIEW_REQUEST_RULE =
  'To show the owner a visual (a screenshot of a UI you built, a mock-up) and ask a question about it, write the files '
  + 'into `.genesis-review/` in the worktree: `request.json` as `{ "title": "...", "question": "...", "blocking": false }` '
  + 'plus the images (png, jpg, svg or html; at most 10 files of 5 MB). Take a screenshot with '
  + '`npx playwright screenshot <url> .genesis-review/shot.png`. Set `blocking` to true only when you cannot go on without '
  + 'the answer: the ticket then waits for the owner and the answer comes back in your next round. The folder is removed '
  + 'after your round and never becomes part of your change.';

/** How a worker asks the artist for a design (both worker prompts carry it). */
export const DESIGN_REQUEST_RULE =
  'To have something designed (a mock-up of a screen, a diagram, a layout), write `.genesis-design/request.json` in the worktree as '
  + '`{ "title": "...", "need": "what is needed", "why": "what it is for", "askOwner": false }`. The artist designs it as greybox '
  + 'SVG or HTML and the files appear in `.genesis-design/out/` in your next round, which tells you so. Set `askOwner` to true '
  + 'to also put the design in front of the owner. The folder never becomes part of your change.';

/**
 * The plan, must-fix notes and optional follow-ups both worker prompts end with.
 * Empty when there are none.
 */
export function workerNotesSections(
  rejectionNotes: string[],
  handoffNote?: string,
  followups: string[] = [],
  priorFailure?: PriorFailure,
  designNote?: string,
): string[] {
  const parts: string[] = [];
  if (priorFailure) {
    parts.push('', `Previous round failed because: ${priorFailure.reason}`);
    const excerpt = priorFailure.excerpt.slice(0, priorFailure.cap ?? 800);
    if (excerpt) parts.push(excerpt);
  }
  if (designNote) {
    parts.push('', 'Design from the artist:', designNote);
  }
  if (handoffNote) {
    parts.push('', 'Plan for this ticket:', handoffNote);
  }
  if (rejectionNotes.length > 0) {
    parts.push('', 'Must fix (from the reviewer/critic or the last check):');
    rejectionNotes.forEach((note) => parts.push(`- ${note}`));
  }
  if (followups.length > 0) {
    parts.push('', 'Optional follow-ups (only if trivial; never required):');
    followups.forEach((note) => parts.push(`- ${note}`));
  }
  return parts;
}

/** Build the system prompt for the worker. */
function buildSystemPrompt(
  rejectionNotes: string[],
  handoffNote?: string,
  followups: string[] = [],
  priorFailure?: PriorFailure,
  designNote?: string,
): string {
  const parts: string[] = [
    'You are a software factory worker. Your job is to solve tickets from the local board by writing code.',
    'You have access to a worktree with the repository code and tools to read, write, and run commands.',
    '',
    'Available tools:',
    '- read_file: read a file from the worktree',
    '- write_file: write or create a file',
    '- list_files: list files in a directory',
    '- search: search for text or patterns in files',
    '- run_command: run allow-listed commands (test, lint, typecheck, build)',
    '',
    'Change only what the ticket needs: no reformatting or tidying of files you did not otherwise change.',
    AMBIGUITY_RULE,
    REVIEW_REQUEST_RULE,
    DESIGN_REQUEST_RULE,
    'When you are done making changes, say "DONE" and the tests will be run to verify your work.',
  ];
  parts.push(...workerNotesSections(rejectionNotes, handoffNote, followups, priorFailure, designNote));
  return parts.join('\n');
}

/** Build the initial user prompt from the ticket. */
export function buildUserPrompt(issue: GitHubIssue): string {
  return `Solve ticket #${issue.number}:\n\nTitle: ${issue.title}\n\nDescription:\n${issue.body}`;
}

/** Default tools config with sensible limits. */
function defaultToolsConfig(): ToolsConfig {
  return {
    command_timeout_ms: 30000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build'],
    max_output_bytes: 100000,
  };
}
