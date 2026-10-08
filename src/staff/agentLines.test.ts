/** Agent SDK messages to staff lines, with hand-built messages. */

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { MAX_OUTPUT_TEXT, staffLinesFromAgentMessage, toolLine } from './agentLines.js';

const assistant = (content: unknown[], extra: Record<string, unknown> = {}): SDKMessage =>
  ({ type: 'assistant', session_id: 's', parent_tool_use_id: null, message: { id: 'm1', content }, ...extra }) as unknown as SDKMessage;

const user = (content: unknown): SDKMessage =>
  ({ type: 'user', session_id: 's', parent_tool_use_id: null, message: { role: 'user', content } }) as unknown as SDKMessage;

describe('staffLinesFromAgentMessage', () => {
  it('turns assistant text into say lines and tool calls into tool lines', () => {
    const lines = staffLinesFromAgentMessage(
      assistant([
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: '  I will run the tests.  ' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test\necho done' } },
        { type: 'text', text: '   ' },
      ]),
    );
    expect(lines).toEqual([
      { kind: 'say', text: 'I will run the tests.' },
      { kind: 'tool', text: 'Bash: npm test' },
    ]);
  });

  it('turns tool results into output lines, joined and trimmed', () => {
    expect(
      staffLinesFromAgentMessage(
        user([
          { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'one' }, { type: 'image' }, { type: 'text', text: 'two\n' }] },
          { type: 'tool_result', tool_use_id: 't2', content: 'plain' },
          { type: 'tool_result', tool_use_id: 't3', content: '' },
        ]),
      ),
    ).toEqual([
      { kind: 'output', text: 'one\ntwo' },
      { kind: 'output', text: 'plain' },
    ]);
    const long = staffLinesFromAgentMessage(user([{ type: 'tool_result', content: 'y'.repeat(5000) }]));
    expect(long[0]!.text).toHaveLength(MAX_OUTPUT_TEXT);
    expect(long[0]!.text.endsWith('…')).toBe(true);
  });

  it('ignores system, result and stream messages, plain prompts and a scout\'s own messages', () => {
    expect(staffLinesFromAgentMessage({ type: 'system', subtype: 'init' } as unknown as SDKMessage)).toEqual([]);
    expect(staffLinesFromAgentMessage({ type: 'result', subtype: 'success', result: 'ok' } as unknown as SDKMessage)).toEqual([]);
    expect(staffLinesFromAgentMessage({ type: 'stream_event', event: {} } as unknown as SDKMessage)).toEqual([]);
    expect(staffLinesFromAgentMessage(user('Fix issue #7'))).toEqual([]);
    expect(staffLinesFromAgentMessage(assistant([{ type: 'text', text: 'scouting' }], { parent_tool_use_id: 't9' }))).toEqual([]);
  });

  it('writes tool calls as one-liners, with paths inside the worktree made relative', () => {
    const cwd = 'C:\\wt\\issue-7';
    expect(toolLine('Edit', { file_path: 'C:\\wt\\issue-7\\src\\board\\index.ts' }, cwd)).toBe('Edit: src/board/index.ts');
    expect(toolLine('Read', { file_path: 'src/x.ts' }, cwd)).toBe('Read: src/x.ts');
    expect(toolLine('Write', { file_path: '/elsewhere/y.ts' }, cwd)).toBe('Write: /elsewhere/y.ts');
    expect(toolLine('Grep', { pattern: 'runIssue', path: 'C:/wt/issue-7/src' }, cwd)).toBe('Grep: "runIssue" in src');
    expect(toolLine('Grep', { pattern: 'x' })).toBe('Grep: "x"');
    expect(toolLine('Glob', { pattern: '**/*.ts' })).toBe('Glob: **/*.ts');
    expect(toolLine('Agent', { description: 'Find the callers', prompt: 'long' })).toBe('Scout: Find the callers');
    expect(toolLine('WebFetch', { url: 'https://example.com' })).toBe('WebFetch: {"url":"https://example.com"}');
    expect(toolLine('Bash', { command: 'x'.repeat(300) })).toHaveLength(206);
  });
});
