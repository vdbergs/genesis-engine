/**
 * Tests for the Agent SDK worker: a fake `query` stands in for Claude Code.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { guardToolUse, LOAD_FAILURE_PROMPT, PLANNER_TOOLS, runAgentPlanner, runAgentWorker, runsWholeSuite, WHOLE_SUITE_DENIED, WORKER_TOOLS } from './agentWorker.js';
import type { AgentQuery, ClaudeAgentConfig } from '../providers/claude-agent.js';
import type { GitHubIssue } from '../github/types.js';
import type { ToolsConfig } from '../config/types.js';
import type { StaffRecorder } from '../staff/index.js';
import { AMBIGUITY_RULE } from './worker.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-agent-worker-'));
  dirs.push(dir);
  return dir;
}

const issue: GitHubIssue = { number: 7, title: 'Fix it', body: 'Please fix it.' } as GitHubIssue;

const config: ClaudeAgentConfig = {
  models: { haiku: { id: 'claude-haiku-4-5-20251001' }, sonnet: { id: 'claude-sonnet-5-5' } },
  proxyUrl: 'http://127.0.0.1:8787',
};

const toolsConfig: ToolsConfig = {
  command_timeout_ms: 5000,
  allowed_commands: ['test'],
  max_output_bytes: 100000,
};

function assistant(id: string): SDKMessage {
  return { type: 'assistant', session_id: 's1', message: { id } } as unknown as SDKMessage;
}

function success(): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    session_id: 's1',
    usage: { input_tokens: 100, output_tokens: 20 },
  } as unknown as SDKMessage;
}

type Script = (call: { prompt: string; options: Options }, index: number) => SDKMessage[];

function scripted(script: Script): { query: AgentQuery; calls: { prompt: string; options: Options }[] } {
  const calls: { prompt: string; options: Options }[] = [];
  const query: AgentQuery = ({ prompt, options }) => {
    const call = { prompt, options: options ?? {} };
    calls.push(call);
    const messages = script(call, calls.length - 1);
    return (async function* () {
      yield* messages;
    })();
  };
  return { query, calls };
}

/** A worktree whose `npm test` passes or fails by `exit`. */
function worktreeWithTest(exit: 0 | 1): string {
  const dir = tempDir();
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'wt', scripts: { test: `node -e "process.exit(${exit})"` } }),
  );
  return dir;
}

const roleConfig = { model: 'haiku' as const, effort: 'medium' as const };

describe('runAgentWorker', () => {
  // Hermetic: the Claude desktop app sets ANTHROPIC_BASE_URL for what it starts, and the
  // proxy check rightly refuses it; these tests must not depend on the shell they run in.
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('runs the session in the worktree with Claude Code tools and the proxy', async () => {
    const worktree = worktreeWithTest(0);
    const { query, calls } = scripted(() => [assistant('m1'), success()]);
    const result = await runAgentWorker({
      issue,
      worktree,
      config,
      roleConfig,
      toolsConfig,
      query,
      env: { PATH: '/bin', ANTHROPIC_API_KEY: 'sk' },
    });
    const options = calls[0]!.options;
    expect(options.cwd).toBe(worktree);
    expect(options.tools).toEqual(WORKER_TOOLS);
    expect(options.model).toBe('claude-haiku-4-5-20251001');
    expect(options.env!.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');
    expect(options.env!.ANTHROPIC_API_KEY).toBeUndefined();
    expect(calls[0]!.prompt).toContain('ticket #7');
    expect(result).toMatchObject({ outcome: 'done', turns: 1, usage: { input: 100, output: 20 } });
  });

  it('gives the lead engineer a scout swarm on the swarm model through the Agent tool', async () => {
    const { query, calls } = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig: { model: 'sonnet', effort: 'medium' },
      toolsConfig,
      query,
      swarm: 'haiku',
    });
    const options = calls[0]!.options;
    expect(options.tools).toEqual([...WORKER_TOOLS, 'Agent']);
    expect(options.agents?.scout).toMatchObject({ model: 'claude-haiku-4-5-20251001', tools: ['Read', 'Glob', 'Grep', 'Bash'] });
    expect(guardToolUse(tempDir(), 'Agent', { prompt: 'find callers' }).behavior).toBe('allow');
  });

  it('sends no effort for Haiku and clamped effort for Sonnet', async () => {
    const haiku = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig: { model: 'haiku', effort: 'medium' },
      toolsConfig,
      query: haiku.query,
    });
    expect(haiku.calls[0]!.options).not.toHaveProperty('effort');

    const sonnet = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig: { model: 'sonnet', effort: 'high' as 'medium' },
      toolsConfig,
      query: sonnet.query,
    });
    expect(sonnet.calls[0]!.options.effort).toBe('medium');
  });

  it('carries the design request rule and tells the worker where the artist put its design', async () => {
    const { query, calls } = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
      designNote: 'Design "Login" is in .genesis-design/out/: login.svg',
    });
    const system = JSON.stringify(calls[0]!.options.systemPrompt);
    expect(system).toContain('.genesis-design/request.json');
    expect(system).toContain('Design from the artist:\\nDesign \\"Login\\" is in .genesis-design/out/: login.svg');
  });

  it('puts the handoff note and rejection notes in the system prompt', async () => {
    const { query, calls } = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
      handoffNote: 'left off at parser',
      rejectionNotes: ['missing test'],
    });
    const system = JSON.stringify(calls[0]!.options.systemPrompt);
    expect(system).toContain('left off at parser');
    expect(system).toContain('missing test');
  });

  it('labels the plan, the must-fix notes and the optional follow-ups, and states the ambiguity rule', async () => {
    const { query, calls } = scripted(() => [assistant('m1'), success()]);
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
      handoffNote: 'Step 1: add the pager',
      rejectionNotes: ['Critic: no test for page 2'],
      followups: ['rename pager to paginator'],
    });
    const system = JSON.stringify(calls[0]!.options.systemPrompt);
    expect(system).toContain('Plan for this ticket:\\nStep 1: add the pager');
    expect(system).toContain('Must fix (from the reviewer/critic or the last check):\\n- Critic: no test for page 2');
    expect(system).toContain('Optional follow-ups (only if trivial; never required):\\n- rename pager to paginator');
    expect(system).toContain(AMBIGUITY_RULE);
    for (const text of ['.genesis-review/', 'request.json', 'title', 'question', 'blocking', 'npx playwright screenshot']) {
      expect(system).toContain(text);
    }
    expect(system).not.toContain('GitHub issue');
    expect(system).not.toContain('Previous session notes');
  });

  it('counts distinct assistant message ids as turns', async () => {
    const { query } = scripted(() => [assistant('a'), assistant('a'), assistant('b'), assistant('c'), success()]);
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
    });
    expect(result.turns).toBe(3);
  });

  it('passes the 40-turn limit as maxTurns and reports turn_limit', async () => {
    const { query, calls } = scripted(() => [
      assistant('a'),
      { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], usage: {} } as unknown as SDKMessage,
    ]);
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
    });
    expect(calls[0]!.options.maxTurns).toBe(40);
    expect(result.outcome).toBe('turn_limit');
  });

  it('resumes the session with the failure output when tests fail, sharing the turn budget', async () => {
    const worktree = worktreeWithTest(1);
    const { query, calls } = scripted((_call, index) => {
      if (index === 1) {
        // Second run: make the tests pass.
        writeFileSync(
          path.join(worktree, 'package.json'),
          JSON.stringify({ name: 'wt', scripts: { test: 'node -e "process.exit(0)"' } }),
        );
      }
      return [assistant(`m${index}a`), assistant(`m${index}b`), success()];
    });
    const result = await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.options.resume).toBe('s1');
    expect(calls[1]!.options.maxTurns).toBe(38);
    expect(calls[1]!.prompt).toContain('Test command failed');
    expect(result).toMatchObject({ outcome: 'done', turns: 4 });
  });

  /** A worktree whose test fails with `firstOutput` on the first run and passes after. */
  function worktreeFailingOnce(firstOutput: string): string {
    const worktree = tempDir();
    writeFileSync(path.join(worktree, 'first.txt'), firstOutput);
    const script =
      "const fs=require('fs');fs.appendFileSync('order','test;');if(fs.existsSync('ran'))process.exit(0);" +
      "fs.writeFileSync('ran','1');console.error(fs.readFileSync('first.txt','utf8'));process.exit(1)";
    writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ name: 'wt', scripts: { test: `node -e "${script}"` } }));
    return worktree;
  }
  const LOAD_TIMEOUT = 'FAIL  src/git/worktrees.test.ts > mergeBase > merges\nError: Test timed out in 60000ms.';

  it('re-runs a check that failed only on load timeouts alone, and counts a pass as done', async () => {
    const worktree = worktreeFailingOnce(LOAD_TIMEOUT);
    const { query, calls } = scripted(() => [assistant('m'), success()]);
    const staff = fakeStaff();
    const beforeCheck = vi.fn(async () => {
      appendFileSync(path.join(worktree, 'order'), 'hook;');
    });
    const result = await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query, staff, beforeCheck, changedFiles: async () => ['src/a.ts'] });
    expect(result.outcome).toBe('done');
    expect(calls).toHaveLength(1);
    expect(result.testOutput).toContain('(re-run alone: the first run failed on load timeouts)');
    expect(readFileSync(path.join(worktree, 'order'), 'utf8')).toBe('hook;test;hook;test;');
    expect(staff.lines.some(([, text]) => text.startsWith('Tests failed only on load timeouts'))).toBe(true);
    expect(staff.lines.some(([kind, text]) => kind === 'status' && text === 'Running the full tests (test) alone')).toBe(true);
    expect(staff.lines.some(([kind, text]) => kind === 'test' && text.startsWith('Tests passed (re-run alone)'))).toBe(true);
  });

  it('sends a failure in the code straight back to the worker, without a re-run', async () => {
    const worktree = worktreeFailingOnce('FAIL  src/a.test.ts > a\nAssertionError: expected 1 to be 2');
    const { query, calls } = scripted((_call, index) => [assistant(`m${index}`), success()]);
    const staff = fakeStaff();
    const result = await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query, staff, changedFiles: async () => [] });
    expect(result.outcome).toBe('done');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).toContain('Test command failed');
    expect(readFileSync(path.join(worktree, 'order'), 'utf8')).toBe('test;test;');
  });

  it('tells the worker a repeated load failure is the factory, not its code', async () => {
    const worktree = worktreeWithTest(1);
    writeFileSync(
      path.join(worktree, 'package.json'),
      JSON.stringify({ name: 'wt', scripts: { test: 'node -e "console.error(\'Error: [vitest-worker]: Timeout calling \\"onTaskUpdate\\"\');process.exit(1)"' } }),
    );
    const { query, calls } = scripted((_call, index) => {
      if (index === 1) writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ name: 'wt', scripts: { test: 'node -e "process.exit(0)"' } }));
      return [assistant(`m${index}`), success()];
    });
    const result = await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query, changedFiles: async () => [] });
    expect(result.outcome).toBe('done');
    expect(calls[1]!.prompt).toContain(LOAD_FAILURE_PROMPT);
  });

  it('ends the round at the time limit, not counting time waiting for a test slot', async () => {
    let clock = 0;
    const { query, calls } = scripted((_call, index) => {
      clock += 40 * 60_000; // each session call takes 40 minutes
      return [assistant(`m${index}`), success()];
    });
    const staff = fakeStaff();
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(1),
      config,
      roleConfig,
      toolsConfig,
      query,
      staff,
      roundLimitMinutes: 60,
      now: () => clock,
      changedFiles: async () => [],
    });
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ outcome: 'turn_limit', timeLimited: true });
    expect(staff.lines.some(([, text]) => text === 'Round time limit reached (60 minutes of work)')).toBe(true);
    expect(staff.ended).toEqual([['failed', 'time limit']]);
  });

  it('stops before starting when the stop signal is already aborted', async () => {
    const { query, calls } = scripted(() => [success()]);
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
      stop: AbortSignal.abort(),
    });
    expect(result.outcome).toBe('stopped');
    expect(calls).toHaveLength(0);
  });

  it('finishes the current turn, then stops at the next turn boundary', async () => {
    const controller = new AbortController();
    const query: AgentQuery = () =>
      (async function* () {
        yield assistant('a');
        controller.abort();
        yield assistant('b');
        throw new Error('should have stopped');
      })();
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
      stop: controller.signal,
    });
    expect(result).toMatchObject({ outcome: 'stopped', turns: 1 });
  });

  it('reports the last tool called on a turn_limit result, or none', async () => {
    const limit = { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], usage: {} } as unknown as SDKMessage;
    const withTool = {
      type: 'assistant',
      message: { id: 'a', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] },
    } as unknown as SDKMessage;
    const run = (messages: SDKMessage[]) =>
      runAgentWorker({ issue, worktree: worktreeWithTest(0), config, roleConfig, toolsConfig, query: scripted(() => messages).query });
    expect((await run([withTool, limit])).lastStep).toBe('Bash');
    expect((await run([assistant('b'), limit])).lastStep).toBe('none');
  });

  it('treats a resumed session running out of turns as turn_limit (first Genesis run, #106)', async () => {
    let call = 0;
    const query: AgentQuery = () =>
      (async function* () {
        call += 1;
        if (call === 1) {
          // First session: 38 turns of work, then the tests fail.
          for (let i = 0; i < 38; i++) yield assistant(`m${i}`);
          yield success();
          return;
        }
        // Resumed with 2 turns left: Claude Code throws instead of returning error_max_turns.
        yield assistant('r1');
        throw new Error('Claude Code returned an error result: Reached maximum number of turns (2)');
      })();
    const result = await runAgentWorker({ issue, worktree: worktreeWithTest(1), config, roleConfig, toolsConfig, query });
    expect(result.outcome).toBe('turn_limit');
  });

  it('keeps the error text for other failures', async () => {
    const query: AgentQuery = () =>
      (async function* () {
        yield assistant('m1');
        throw new Error('Claude Code process exited with code 1');
      })();
    const result = await runAgentWorker({ issue, worktree: worktreeWithTest(0), config, roleConfig, toolsConfig, query });
    expect(result).toMatchObject({ outcome: 'error', errorCode: 'ProviderError', errorDetail: 'Claude Code process exited with code 1' });
  });

  it('reports a provider error with its code', async () => {
    const { query } = scripted(() => [
      { type: 'assistant', error: 'rate_limit', session_id: 's1', message: { id: 'm1' } } as unknown as SDKMessage,
      { type: 'result', subtype: 'success', is_error: true, result: 'limit', usage: {} } as unknown as SDKMessage,
    ]);
    const result = await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      query,
    });
    expect(result).toMatchObject({ outcome: 'error', errorCode: 'RateLimited' });
  });

  it('gates every tool call through the worktree guard', async () => {
    const worktree = worktreeWithTest(0);
    let verdicts: unknown[] = [];
    const query: AgentQuery = ({ options }) =>
      (async function* () {
        const can = options!.canUseTool!;
        const signal = new AbortController().signal;
        const meta = { signal, toolUseID: 't', requestId: 'r' };
        verdicts = [
          await can('Write', { file_path: 'src/a.ts' }, meta),
          await can('Write', { file_path: '/etc/passwd' }, meta),
        ];
        yield assistant('m1');
        yield success();
      })();
    await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query });
    expect(verdicts[0]).toMatchObject({ behavior: 'allow' });
    expect(verdicts[1]).toMatchObject({ behavior: 'deny' });
  });
});

/** A staff session that keeps what it is told, in order. */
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

function talking(id: string, content: unknown[]): SDKMessage {
  return { type: 'assistant', session_id: 's1', parent_tool_use_id: null, message: { id, content } } as unknown as SDKMessage;
}

describe('runAgentWorker on the staff board', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('records what the agent says and does, its turns and tokens, the test run, and ends with tests passed', async () => {
    const worktree = worktreeWithTest(1);
    const { query } = scripted((_call, index) => {
      if (index === 1) {
        writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ name: 'wt', scripts: { test: 'node -e "process.exit(0)"' } }));
        return [talking('m2', [{ type: 'text', text: 'Fixed it.' }]), success()];
      }
      return [
        talking('m1', [
          { type: 'text', text: 'Looking at the code.' },
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(worktree, 'src', 'a.ts') } },
        ]),
        {
          type: 'user',
          session_id: 's1',
          parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'export const a = 1;' }] },
        } as unknown as SDKMessage,
        success(),
      ];
    });
    const staff = fakeStaff();

    const result = await runAgentWorker({ issue, worktree, config, roleConfig, toolsConfig, query, staff, changedFiles: async () => [] });

    expect(result.outcome).toBe('done');
    // Each test run is announced ("Running the full tests") before its result.
    expect(staff.lines.map(([kind]) => kind)).toEqual(['say', 'tool', 'output', 'status', 'test', 'say', 'status', 'test']);
    expect(staff.lines[1]).toEqual(['tool', 'Read: src/a.ts']);
    expect(staff.lines[2]).toEqual(['output', 'export const a = 1;']);
    expect(staff.lines[3]![1]).toMatch(/^Running the full tests/);
    expect(staff.lines[4]![1]).toMatch(/^Tests failed/);
    expect(staff.lines[7]![1]).toMatch(/^Tests passed/);
    expect(staff.progressed).toContainEqual({ turns: 1 });
    expect(staff.progressed.at(-1)).toEqual({ turns: 2, tokens: { input: 200, output: 40 } });
    expect(staff.ended).toEqual([['done', 'tests passed']]);
  });

  it('ends with turn limit, stopped or error, with a status line', async () => {
    const turnLimit = fakeStaff();
    await runAgentWorker({
      issue,
      worktree: worktreeWithTest(0),
      config,
      roleConfig,
      toolsConfig,
      staff: turnLimit,
      query: scripted(() => [assistant('a'), { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], usage: {} } as unknown as SDKMessage]).query,
    });
    expect(turnLimit.lines.at(-1)).toEqual(['status', 'Turn limit reached']);
    expect(turnLimit.ended).toEqual([['failed', 'turn limit']]);

    const stopped = fakeStaff();
    await runAgentWorker({ issue, worktree: worktreeWithTest(0), config, roleConfig, toolsConfig, staff: stopped, stop: AbortSignal.abort(), query: scripted(() => []).query });
    expect(stopped.lines).toEqual([['status', 'Stopped']]);
    expect(stopped.ended).toEqual([['stopped', 'stopped']]);

    const failed = fakeStaff();
    const query: AgentQuery = () =>
      (async function* () {
        yield assistant('m1');
        throw new Error('Claude Code process exited with code 1');
      })();
    await runAgentWorker({ issue, worktree: worktreeWithTest(0), config, roleConfig, toolsConfig, staff: failed, query });
    expect(failed.lines).toEqual([['status', 'Error: Claude Code process exited with code 1']]);
    expect(failed.ended).toEqual([['failed', 'error']]);
  });

  it('records the plan writer and ends with plan written, or error when it fails', async () => {
    const staff = fakeStaff();
    const { query } = scripted(() => [
      talking('m1', [{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'runIssue', path: 'src' } }]),
      { ...(success() as object), result: 'PLAN' } as unknown as SDKMessage,
    ]);
    await runAgentPlanner({ worktree: tempDir(), config, roleConfig: { model: 'sonnet' }, system: 'S', prompt: 'P', query, staff });
    expect(staff.lines).toEqual([['tool', 'Grep: "runIssue" in src']]);
    expect(staff.progressed).toEqual([{ turns: 1 }, { tokens: { input: 100, output: 20 } }]);
    expect(staff.ended).toEqual([['done', 'plan written']]);

    const failed = fakeStaff();
    await expect(
      runAgentPlanner({ worktree: tempDir(), config, roleConfig: { model: 'sonnet' }, system: 'S', prompt: 'P', query: scripted(() => [assistant('m1')]).query, staff: failed }),
    ).rejects.toThrow();
    expect(failed.ended).toEqual([['failed', 'error']]);
    expect(failed.lines[0]![1]).toMatch(/^Error: /);
  });
});

describe('guardToolUse', () => {
  const worktree = tempDir();
  mkdirSync(path.join(worktree, 'src'));

  it.each([
    ['Read', { file_path: 'src/a.ts' }],
    ['Write', { file_path: path.join(worktree, 'src', 'new.ts') }],
    ['Edit', { file_path: 'src/a.ts' }],
    ['Glob', { pattern: '**/*.ts' }],
    ['Grep', { pattern: 'x', path: 'src' }],
    ['Bash', { command: 'npx vitest run src/a.test.ts' }],
    ['Bash', { command: 'git add -A && git commit -m "x"' }],
    ['Bash', { command: 'node script.js > /dev/null' }],
    ['Bash', { command: 'git fetch origin main && git merge origin/main' }],
    ['Bash', { command: 'git checkout origin/genesis/issue-99 -- client/src/world' }],
    ['Bash', { command: 'git checkout -- src/a.ts' }],
    ['Bash', { command: 'git status && git log --oneline -3' }],
    ['Bash', { command: 'git branch --show-current' }],
    ['Bash', { command: 'npx prettier --write src/a.ts client/src/b.ts' }],
    ['Bash', { command: 'npm run lint' }],
  ])('allows %s %j', (tool, input) => {
    expect(guardToolUse(worktree, tool, input).behavior).toBe('allow');
  });

  it.each([
    ['Read', { file_path: '../outside.txt' }],
    ['Write', { file_path: path.join(tmpdir(), 'elsewhere.txt') }],
    ['Edit', { file_path: '/etc/hosts' }],
    ['Grep', { pattern: 'x', path: '..' }],
    ['Bash', { command: 'cat ../secrets' }],
    ['Bash', { command: 'cat /etc/passwd' }],
    ['Bash', { command: 'git push origin main' }],
    ['Bash', { command: 'npm test && git push' }],
    ['Bash', { command: 'curl https://example.com' }],
    ['Bash', { command: 'gh pr create' }],
    ['Bash', { command: 'git checkout genesis/issue-161' }],
    ['Bash', { command: 'git checkout -b other' }],
    ['Bash', { command: 'npm test; git switch main' }],
    ['Bash', { command: 'git stash' }],
    ['Bash', { command: 'git reset --hard origin/main' }],
    ['Bash', { command: 'git worktree add x' }],
    ['Bash', { command: 'git branch -D genesis/issue-1' }],
    ['Bash', { command: 'git clean -fd' }],
    ['Bash', { command: 'npm run format' }],
    ['Bash', { command: 'npx prettier --write .' }],
    ['Bash', { command: 'npm test && prettier -w .' }],
    ['WebFetch', { url: 'https://example.com' }],
    ['Task', {}],
  ])('denies %s %j', (tool, input) => {
    expect(guardToolUse(worktree, tool, input).behavior).toBe('deny');
  });

  it('denies running the whole test suite, and allows test files and other commands', () => {
    for (const command of [
      'npm run verify',
      'npm test',
      'npm test -w client',
      'npm run test:e2e:verify',
      'npx vitest run',
      'npx vitest run --reporter=dot > .vt.log 2>&1; grep -A40 Unhandled .vt.log',
      'cd client && npx vitest run --exclude src/git/worktrees.test.ts',
      'npx vitest',
      'node node_modules/vitest/vitest.mjs run',
      'npx playwright test',
    ]) {
      expect(runsWholeSuite(command), command).toBe(true);
    }
    for (const command of [
      'npx vitest run src/world/town.test.ts',
      'npx vitest run src/world -t "plots"',
      'cd client && npx vitest run src/hud 2>&1 | tail -5',
      'npx playwright test e2e/board.spec.ts',
      'npx tsc --noEmit -p .',
      'npm run lint',
      'npm run build',
      'git log --oneline -3',
    ]) {
      expect(runsWholeSuite(command), command).toBe(false);
    }
    const dir = tempDir();
    expect(guardToolUse(dir, 'Bash', { command: 'npm run verify' })).toEqual({ behavior: 'deny', message: WHOLE_SUITE_DENIED });
  });

  it('denies a symlink that points outside the worktree', () => {
    const outside = tempDir();
    try {
      symlinkSync(outside, path.join(worktree, 'link'), 'junction');
    } catch {
      return; // symlinks unavailable on this machine
    }
    expect(guardToolUse(worktree, 'Read', { file_path: 'link/file.txt' }).behavior).toBe('deny');
  });
});

describe('runAgentPlanner', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('runs a read-only session in the worktree and returns the plan text', async () => {
    const worktree = tempDir();
    const { query, calls } = scripted(() => [
      assistant('m1'),
      { ...(success() as object), result: '  1. Files: src/a.ts  ' } as unknown as SDKMessage,
    ]);

    const plan = await runAgentPlanner({ worktree, config, roleConfig: { model: 'sonnet' }, system: 'SYS', prompt: 'PLAN IT', query });

    expect(plan).toBe('1. Files: src/a.ts');
    const options = calls[0]!.options;
    expect(options.tools).toEqual(PLANNER_TOOLS);
    expect(options.cwd).toBe(worktree);
    const canUse = options.canUseTool!;
    const signal = new AbortController().signal;
    expect((await canUse('Read', { file_path: 'src/a.ts' }, { signal } as never))?.behavior).toBe('allow');
    expect((await canUse('Write', { file_path: 'src/a.ts' }, { signal } as never))?.behavior).toBe('deny');
    expect((await canUse('Read', { file_path: '../outside.txt' }, { signal } as never))?.behavior).toBe('deny');
  });

  it('throws when the session ends without a plan', async () => {
    const { query } = scripted(() => [assistant('m1')]);
    await expect(
      runAgentPlanner({ worktree: tempDir(), config, roleConfig: { model: 'sonnet' }, system: 'S', prompt: 'P', query }),
    ).rejects.toThrow();
  });
});
