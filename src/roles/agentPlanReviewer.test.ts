import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentQuery, ClaudeAgentConfig } from '../providers/claude-agent.js';
import type { StaffRecorder } from '../staff/index.js';
import { runAgentPlanReviewer } from './agentPlanReviewer.js';
import { PLANNER_TOOLS } from './agentWorker.js';
import { PLAN_REVIEWER_MAX_TURNS } from './plan.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-plan-reviewer-'));
  dirs.push(dir);
  return dir;
}

const config: ClaudeAgentConfig = {
  models: { opus: { id: 'claude-opus-5-5' }, sonnet: { id: 'claude-sonnet-5-5' } },
  proxyUrl: 'http://127.0.0.1:8787',
};
const roleConfig = { model: 'opus' as const, effort: 'medium' as const };

function talking(id: string, content: unknown[]): SDKMessage {
  return { type: 'assistant', session_id: 's1', parent_tool_use_id: null, message: { id, content } } as unknown as SDKMessage;
}

function result(text: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: 's1',
    usage: { input_tokens: 100, output_tokens: 20 },
  } as unknown as SDKMessage;
}

function scripted(messages: SDKMessage[]): { query: AgentQuery; calls: { prompt: string; options: Options }[] } {
  const calls: { prompt: string; options: Options }[] = [];
  const query: AgentQuery = ({ prompt, options }) => {
    calls.push({ prompt, options: options ?? {} });
    return (async function* () {
      yield* messages;
    })();
  };
  return { query, calls };
}

function fakeStaff(): StaffRecorder & { lines: Array<[string, string]>; progressed: unknown[]; ended: unknown[] } {
  const lines: Array<[string, string]> = [];
  const progressed: unknown[] = [];
  const ended: unknown[] = [];
  return {
    lines,
    progressed,
    ended,
    line: (kind, text) => lines.push([kind, text]),
    progress: (update) => progressed.push(update),
    end: (status, outcome) => ended.push([status, outcome]),
  };
}

const VERDICT = '{"verdict":"approve","notes":[],"followups":["Name the test file"]}';

describe('runAgentPlanReviewer', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('runs a read-only, turn-capped session in the worktree through the proxy and returns the reply', async () => {
    const worktree = tempDir();
    const { query, calls } = scripted([talking('m1', [{ type: 'text', text: 'Checking src/a.ts' }]), result(`  ${VERDICT}  `)]);

    const reply = await runAgentPlanReviewer({ worktree, config, roleConfig, system: 'SYS', prompt: 'REVIEW', query, env: { PATH: '/bin' } });

    expect(reply).toBe(VERDICT);
    expect(calls).toHaveLength(1);
    const { prompt, options } = calls[0]!;
    expect(prompt).toBe('REVIEW');
    expect(options.model).toBe('claude-opus-5-5');
    expect(options.cwd).toBe(worktree);
    expect(options.tools).toEqual(PLANNER_TOOLS);
    expect(options.maxTurns).toBe(PLAN_REVIEWER_MAX_TURNS);
    expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: 'SYS' });
    expect(options.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');

    const canUse = options.canUseTool!;
    const signal = new AbortController().signal;
    expect((await canUse('Grep', { pattern: 'x', path: 'src' }, { signal } as never))?.behavior).toBe('allow');
    expect((await canUse('Edit', { file_path: 'src/a.ts' }, { signal } as never))?.behavior).toBe('deny');
    expect((await canUse('Bash', { command: 'ls' }, { signal } as never))?.behavior).toBe('deny');
    expect((await canUse('Read', { file_path: '../outside.txt' }, { signal } as never))?.behavior).toBe('deny');
  });

  it('honours a custom turn cap', async () => {
    const { query, calls } = scripted([result(VERDICT)]);
    await runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', maxTurns: 5, query });
    expect(calls[0]!.options.maxTurns).toBe(5);
  });

  it('records what it reads and its usage on the staff board, leaving the session open for the verdict', async () => {
    const staff = fakeStaff();
    const { query } = scripted([
      talking('m1', [{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'planIssue', path: 'src' } }]),
      result(VERDICT),
    ]);

    await runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query, staff });

    expect(staff.lines).toEqual([['tool', 'Grep: "planIssue" in src']]);
    expect(staff.progressed).toEqual([{ turns: 1 }, { tokens: { input: 100, output: 20 } }]);
    expect(staff.ended).toEqual([]);
  });

  it('throws when the session ends without a reply, recording the error', async () => {
    const staff = fakeStaff();
    const { query } = scripted([talking('m1', [])]);
    await expect(runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query, staff })).rejects.toThrow();
    expect(staff.lines.at(-1)![0]).toBe('status');
    expect(staff.lines.at(-1)![1]).toMatch(/^Error: /);
    expect(staff.ended).toEqual([]);
  });

  it('retries a rejection with no notes once, then goes ahead with a warning and records the error', async () => {
    const staff = fakeStaff();
    const { query, calls } = scripted([talking('m1', []), result('{"verdict":"reject","notes":[],"followups":[]}')]);
    const reply = await runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query, staff });
    expect(calls).toHaveLength(2);
    const verdict = JSON.parse(reply) as { verdict: string; followups: string[] };
    expect(verdict.verdict).toBe('approve');
    expect(verdict.followups[0]).toMatch(/^Warning: the plan review failed/);
    expect(staff.lines.filter(([, text]) => text.startsWith('Error: ')).length).toBe(2);
  });

  it('retries a rejection after 0 turns once, then goes ahead with a warning', async () => {
    const staff = fakeStaff();
    const { query, calls } = scripted([result('{"verdict":"reject","notes":["Missing tests"],"followups":[]}')]);
    const reply = await runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query, staff });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(reply).verdict).toBe('approve');
    expect(staff.lines.at(-1)![1]).toMatch(/^Error: .*0 turns/);
  });

  it('uses the retry when it gives a real verdict', async () => {
    const replies = ['{"verdict":"reject","notes":[]}', '{"verdict":"reject","notes":["Missing tests"]}'];
    let n = 0;
    const query: AgentQuery = () =>
      (async function* () {
        yield talking(`m${n}`, []);
        yield result(replies[n++]!);
      })();
    const reply = await runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query });
    expect(reply).toContain('Missing tests');
    expect(n).toBe(2);
  });

  it('throws on a turn-limited session', async () => {
    const { query } = scripted([
      { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], usage: {} } as unknown as SDKMessage,
    ]);
    await expect(runAgentPlanReviewer({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', query })).rejects.toThrow();
  });
});
