/**
 * Tests for the worker role.
 *
 * Uses a fake provider and temporary worktrees to test all outcomes:
 * done (tests pass), turn_limit (40 turns), stop signal, provider error,
 * and that rejection notes are included in the prompt.
 */

import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AMBIGUITY_RULE, DESIGN_REQUEST_RULE, buildUserPrompt, runWorker, workerNotesSections } from './worker.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ProviderError } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { RoleAssignment, ToolsConfig } from '../config/types.js';

interface TestFixture {
  worktreeRoot: string;
  config: ToolsConfig;
}

const fixtures: TestFixture[] = [];

function makeFixture(): TestFixture {
  const worktreeRoot = mkdtempSync(path.join(tmpdir(), 'genesis-worker-'));
  const config: ToolsConfig = {
    command_timeout_ms: 5000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build', 'echo'],
    max_output_bytes: 100000,
  };
  const fixture = { worktreeRoot, config };
  fixtures.push(fixture);
  return fixture;
}

function cleanupFixture(fixture: TestFixture): void {
  try {
    rmSync(fixture.worktreeRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

afterEach(() => {
  fixtures.forEach(cleanupFixture);
  fixtures.length = 0;
});

function createTestIssue(): GitHubIssue {
  return {
    number: 1,
    title: 'Fix bug',
    body: 'There is a bug in the code that needs fixing.',
    labels: [],
    state: 'open',
  };
}

describe('design requests', () => {
  it('describes the request file and puts the design note in the notes sections', () => {
    expect(DESIGN_REQUEST_RULE).toContain('.genesis-design/request.json');
    expect(workerNotesSections([], undefined, [], undefined, 'Design is in .genesis-design/out/: a.svg')).toEqual([
      '',
      'Design from the artist:',
      'Design is in .genesis-design/out/: a.svg',
    ]);
    expect(workerNotesSections([], undefined)).toEqual([]);
  });
});

describe('runWorker', () => {
  it('returns done outcome when model stops making tool calls', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    // 'test' runs the npm script; 'echo' is not an executable on Windows
    writeFileSync(
      path.join(fixture.worktreeRoot, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
    );

    // Create a fake provider that makes some tool calls then stops
    const provider = new FakeProvider([
      createFakeResponse({
        text: 'I will fix the bug by modifying the code.',
        toolCalls: [
          {
            name: 'write_file',
            input: { path: 'fix.ts', content: 'export const fixed = true;' },
          },
        ],
        stopReason: 'tool_use',
      }),
      createFakeResponse({
        text: 'Changes complete, tests should pass now.',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    expect(result.outcome).toBe('done');
    expect(result.turns).toBe(2);
    expect(result.usage.input).toBeGreaterThan(0);
  });

  it('returns turn_limit outcome at 40 turns', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    // Create a provider that makes dummy tool calls each turn (so it never exits via tests)
    const responses: ReturnType<typeof createFakeResponse>[] = [];
    for (let i = 0; i < 45; i++) {
      responses.push(
        createFakeResponse({
          text: `Turn ${i + 1}: continuing...`,
          toolCalls: [
            {
              name: 'list_files',
              input: { path: '.' },
            },
          ],
          stopReason: 'tool_use',
        }),
      );
    }

    const provider = new FakeProvider(responses);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      turnLimit: 40,
    });

    expect(result.outcome).toBe('turn_limit');
    expect(result.turns).toBe(40);
  });

  it('returns stopped outcome when stop signal is aborted', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const abortController = new AbortController();
    // Create responses with tool calls so the worker doesn't exit early
    const responses: ReturnType<typeof createFakeResponse>[] = [];
    for (let i = 0; i < 10; i++) {
      responses.push(
        createFakeResponse({
          text: `Turn ${i + 1}`,
          toolCalls: [
            {
              name: 'list_files',
              input: { path: '.' },
            },
          ],
          stopReason: 'tool_use',
        }),
      );
    }

    const provider = new FakeProvider(responses);

    // Start the worker
    const workerPromise = runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      stop: abortController.signal,
    });

    // Let the first turn complete, then abort
    await new Promise((resolve) => setTimeout(resolve, 50));
    abortController.abort();

    const result = await workerPromise;
    expect(['stopped', 'error']).toContain(result.outcome);
    expect(result.turns).toBeGreaterThanOrEqual(1);
  });

  it('returns error outcome on provider rate-limit error', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      new ProviderError('RateLimited', 'Rate limit exceeded', { retryAfterMs: 1000 }),
    ]);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    expect(result.outcome).toBe('error');
    expect(result.errorCode).toBe('RateLimited');
    expect(result.turns).toBe(1);
  });

  it('includes rejection notes in the system prompt', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Will fix the issues.',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    const rejectionNotes = ['Missing error handling', 'Performance issue in loop'];

    await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      rejectionNotes,
    });

    // Check that rejection notes were included in the first system prompt
    const firstRequest = provider.requests[0];
    expect(firstRequest.messages).toBeDefined();
    const systemMsg = firstRequest.messages?.find((m) => m.role === 'system');
    expect(systemMsg?.content).toContain('Missing error handling');
    expect(systemMsg?.content).toContain('Performance issue in loop');
  });

  it('includes handoff note in the system prompt', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Continuing from previous session.',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    const handoffNote = 'Previous session reached 30 turns. Made progress on parser refactor.';

    await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      handoffNote,
    });

    // Check that handoff note was included in the system prompt
    const firstRequest = provider.requests[0];
    expect(firstRequest.messages).toBeDefined();
    const systemMsg = firstRequest.messages?.find((m) => m.role === 'system');
    expect(systemMsg?.content).toContain('Plan for this ticket:');
    expect(systemMsg?.content).toContain(handoffNote);
  });

  it('puts must-fix notes, optional follow-ups and the ambiguity rule in the system prompt', async () => {
    const fixture = makeFixture();
    const provider = new FakeProvider([createFakeResponse({ text: 'Done.', toolCalls: [], stopReason: 'stop' })]);

    await runWorker({
      issue: createTestIssue(),
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      rejectionNotes: ['Reviewer: page 2 starts at item 12'],
      followups: ['rename pager to paginator'],
    });

    const system = provider.requests[0].messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain('Must fix (from the reviewer/critic or the last check):\n- Reviewer: page 2 starts at item 12');
    expect(system).toContain('Optional follow-ups (only if trivial; never required):\n- rename pager to paginator');
    expect(system).toContain(AMBIGUITY_RULE);
    for (const text of ['.genesis-review/', 'request.json', 'title', 'question', 'blocking', 'npx playwright screenshot']) {
      expect(system).toContain(text);
    }
    expect(system).not.toContain('GitHub issue');
  });

  it('round 2 brief contains the previous reason code and excerpt', async () => {
    const fixture = makeFixture();
    const provider = new FakeProvider([createFakeResponse({ text: 'Done.', toolCalls: [], stopReason: 'stop' })]);
    await runWorker({
      issue: createTestIssue(),
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      priorFailure: { reason: 'unit_tests', excerpt: 'FAIL pager.test.ts: expected 12' },
    });
    const system = provider.requests[0].messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain('Previous round failed because: unit_tests');
    expect(system).toContain('FAIL pager.test.ts: expected 12');
  });

  it('round 1 brief has no Previous round failed because section', async () => {
    const fixture = makeFixture();
    const provider = new FakeProvider([createFakeResponse({ text: 'Done.', toolCalls: [], stopReason: 'stop' })]);
    await runWorker({
      issue: createTestIssue(),
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });
    const system = provider.requests[0].messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(system).not.toContain('Previous round failed because');
  });

  it('cuts a prior failure excerpt longer than the cap', async () => {
    const fixture = makeFixture();
    const provider = new FakeProvider([createFakeResponse({ text: 'Done.', toolCalls: [], stopReason: 'stop' })]);
    await runWorker({
      issue: createTestIssue(),
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      priorFailure: { reason: 'unit_tests', excerpt: `${'a'.repeat(10)}${'Z'.repeat(10)}`, cap: 10 },
    });
    const system = provider.requests[0].messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain('a'.repeat(10));
    expect(system).not.toContain('Z');
  });

  it('leaves the optional follow-ups section out when there are none', async () => {
    const fixture = makeFixture();
    const provider = new FakeProvider([createFakeResponse({ text: 'Done.', toolCalls: [], stopReason: 'stop' })]);
    await runWorker({
      issue: createTestIssue(),
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });
    const system = provider.requests[0].messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(system).not.toContain('Optional follow-ups');
    expect(system).not.toContain('Must fix');
  });

  it('asks to solve a ticket, not a GitHub issue', () => {
    expect(buildUserPrompt(createTestIssue())).toMatch(/^Solve ticket #\d+:/);
  });

  it('executes tool calls and appends results to history', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    // Create a test file
    mkdirSync(path.join(fixture.worktreeRoot, 'src'), { recursive: true });
    writeFileSync(path.join(fixture.worktreeRoot, 'src', 'index.ts'), 'export const x = 1;');

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Let me read the index file.',
        toolCalls: [
          {
            name: 'read_file',
            input: { path: 'src/index.ts' },
          },
        ],
        stopReason: 'tool_use',
      }),
      createFakeResponse({
        text: 'I can see the file now. DONE',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    // Verify tool result was appended to history
    expect(provider.requests.length).toBeGreaterThan(1);
    const secondRequest = provider.requests[1];
    expect(secondRequest.messages?.some((m) => m.role === 'user' && m.content.includes('Tool read_file'))).toBe(
      true,
    );
  });

  it('handles tool errors gracefully', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Let me try to read a non-existent file.',
        toolCalls: [
          {
            name: 'read_file',
            input: { path: 'nonexistent.ts' },
          },
        ],
        stopReason: 'tool_use',
      }),
      createFakeResponse({
        text: 'The file does not exist, trying something else. DONE',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    // Worker should continue despite tool error
    expect(result.turns).toBeGreaterThanOrEqual(2);
    const secondRequest = provider.requests[1];
    expect(secondRequest.messages?.some((m) => m.role === 'user' && m.content.includes('Tool read_file error'))).toBe(
      true,
    );
  });

  it('uses default turn limit of 40 when not specified', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    // Create responses for 45 turns with tool calls so it doesn't exit early
    const responses: ReturnType<typeof createFakeResponse>[] = [];
    for (let i = 0; i < 45; i++) {
      responses.push(
        createFakeResponse({
          text: `Turn ${i + 1}`,
          toolCalls: [
            {
              name: 'list_files',
              input: { path: '.' },
            },
          ],
          stopReason: 'tool_use',
        }),
      );
    }

    const provider = new FakeProvider(responses);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
      // turnLimit not specified, should default to 40
    });

    expect(result.outcome).toBe('turn_limit');
    expect(result.turns).toBe(40);
  });

  it('accumulates usage totals across turns', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Turn 1',
        toolCalls: [{ name: 'list_files', input: { path: '.' } }],
        stopReason: 'tool_use',
        usage: { input: 100, output: 50 },
      }),
      createFakeResponse({
        text: 'Turn 2',
        toolCalls: [{ name: 'list_files', input: { path: '.' } }],
        stopReason: 'tool_use',
        usage: { input: 200, output: 100 },
      }),
      createFakeResponse({
        text: 'Turn 3',
        toolCalls: [],
        stopReason: 'stop',
        usage: { input: 50, output: 25 },
      }),
    ]);

    const result = await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    expect(result.usage.input).toBe(350);
    expect(result.usage.output).toBe(175);
  });

  it('handles multiple tool calls in one turn', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    writeFileSync(path.join(fixture.worktreeRoot, 'file1.ts'), 'content1');
    writeFileSync(path.join(fixture.worktreeRoot, 'file2.ts'), 'content2');

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Reading both files',
        toolCalls: [
          { name: 'read_file', input: { path: 'file1.ts' } },
          { name: 'read_file', input: { path: 'file2.ts' } },
        ],
        stopReason: 'tool_use',
      }),
      createFakeResponse({
        text: 'DONE',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig: { model: 'muse', effort: 'medium' },
      toolsConfig: fixture.config,
    });

    // Verify both tool calls were executed
    expect(provider.requests.length).toBeGreaterThanOrEqual(2);
    const secondRequest = provider.requests[1];
    const toolMessages = secondRequest.messages?.filter((m) => m.role === 'user');
    // Should have the original issue prompt plus tool results message
    expect(toolMessages?.length).toBeGreaterThanOrEqual(2);
    // Find the message with tool results (not the issue description)
    const toolResultMsg = toolMessages?.find((m) => m.content.includes('Tool'));
    expect(toolResultMsg?.content).toContain('Tool read_file');
  });

  it('passes effort from role config to provider', async () => {
    const fixture = makeFixture();
    const issue = createTestIssue();

    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Done',
        toolCalls: [],
        stopReason: 'stop',
      }),
    ]);

    const roleConfig: RoleAssignment = { model: 'muse', effort: 'medium' };
    await runWorker({
      issue,
      worktree: fixture.worktreeRoot,
      provider,
      roleConfig,
      toolsConfig: fixture.config,
    });

    const request = provider.requests[0];
    expect(request.effort).toBe('medium');
  });
});
