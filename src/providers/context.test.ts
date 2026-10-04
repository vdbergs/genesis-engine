/**
 * Tests for context management and handoff note generation.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { mkdtemp, rmdir } from 'fs/promises';
import { tmpdir } from 'os';
import type { ModelProvider, ModelResponse } from './types.js';
import { ContextManager, generateHandoffNote, handleCompaction } from './context.js';

describe('ContextManager', () => {
  it('emits compacting event at threshold', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    manager.checkCompaction(0.7, 9100);

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'compacting' }),
    );
  });

  it('emits cleared event on issue done', () => {
    const manager = new ContextManager('gemma', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    manager.clearForNewIssue();

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'cleared' }),
    );
  });
});

describe('generateHandoffNote', () => {
  let mockProvider: ModelProvider;

  beforeEach(() => {
    mockProvider = {
      complete: vi.fn(async (): Promise<ModelResponse> => ({
        text: JSON.stringify({
          timestamp: '2026-10-04T12:00:00Z',
          goal: 'Fix TypeScript errors',
          filesChanged: ['src/providers/ollama.ts'],
          whatWorks: 'Token counting works perfectly',
          whatFailed: 'num_ctx was not being sent',
          nextStep: 'Add options field to request',
        }),
        toolCalls: [],
        usage: { input: 100, output: 50 },
        stopReason: 'stop' as const,
      })),
    };
  });

  it('calls the model and parses handoff note from response', async () => {
    const note = await generateHandoffNote(mockProvider, 'qwen', {
      issueGoal: 'Fix context truncation',
      currentDiff: '+ options: { num_ctx: ... }',
      filesChanged: ['src/providers/ollama.ts'],
    });

    expect(note.goal).toBe('Fix TypeScript errors');
    expect(note.filesChanged).toContain('src/providers/ollama.ts');
    expect(note.whatWorks).toContain('Token counting');
    expect(note.whatFailed).toContain('num_ctx');
    expect(note.nextStep).toContain('options field');
  });

  it('handles model response with markdown code blocks', async () => {
    mockProvider.complete = vi.fn(async () => ({
      text: '```json\n{"timestamp":"2026-10-04T12:00:00Z","goal":"Test","filesChanged":[],"whatWorks":"ok","whatFailed":"none","nextStep":"continue"}\n```',
      toolCalls: [],
      usage: { input: 100, output: 50 },
      stopReason: 'stop' as const,
    }));

    const note = await generateHandoffNote(mockProvider, 'qwen', {
      issueGoal: 'Test',
      currentDiff: 'test',
      filesChanged: [],
    });

    expect(note.goal).toBe('Test');
  });

  it('throws when required fields are missing', async () => {
    mockProvider.complete = vi.fn(async () => ({
      text: JSON.stringify({
        goal: 'Incomplete note',
        // Missing required fields
      }),
      toolCalls: [],
      usage: { input: 100, output: 50 },
      stopReason: 'stop' as const,
    }));

    await expect(
      generateHandoffNote(mockProvider, 'qwen', {
        issueGoal: 'Test',
        currentDiff: 'test',
        filesChanged: [],
      }),
    ).rejects.toThrow('required handoff note fields');
  });
});

describe('handleCompaction', () => {
  let tempDir: string;
  let mockProvider: ModelProvider;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'genesis-test-'));
    mockProvider = {
      complete: vi.fn(async (): Promise<ModelResponse> => ({
        text: JSON.stringify({
          timestamp: '2026-10-04T13:00:00Z',
          goal: 'Implement handoff notes',
          filesChanged: ['src/providers/context.ts', 'src/providers/handoff.ts'],
          whatWorks: 'File I/O working, tests passing',
          whatFailed: 'Nothing yet',
          nextStep: 'Wire up to ContextManager events',
        }),
        toolCalls: [],
        usage: { input: 200, output: 100 },
        stopReason: 'stop' as const,
      })),
    };
  });

  afterEach(async () => {
    await rmdir(tempDir, { recursive: true });
  });

  it('generates note, writes to disk, returns fresh session', async () => {
    const freshSession = await handleCompaction(
      mockProvider,
      'qwen',
      tempDir,
      'You are a coding assistant.',
      'Fix context truncation in Ollama',
      '+ options: { num_ctx }',
      ['src/providers/ollama.ts'],
    );

    // Verify fresh session contains the note in the prompt
    expect(freshSession.systemPrompt).toContain('Handoff Note');
    expect(freshSession.systemPrompt).toContain('Implement handoff notes');
    expect(freshSession.systemPrompt).toContain('File I/O working');

    // Verify note was written to disk
    const notePath = join(tempDir, '.genesis', 'handoff.json');
    const content = await fs.readFile(notePath, 'utf-8');
    const note = JSON.parse(content);
    expect(note.goal).toBe('Implement handoff notes');
    expect(note.filesChanged).toContain('src/providers/context.ts');
  });

  it('returns fresh session with issue and diff in initial messages', async () => {
    const freshSession = await handleCompaction(
      mockProvider,
      'gemma',
      tempDir,
      'System prompt',
      'Test issue',
      'Test diff',
      [],
    );

    expect(freshSession.initialMessages).toHaveLength(1);
    expect(freshSession.initialMessages[0].role).toBe('user');
    expect(freshSession.initialMessages[0].content).toContain('Issue: Test issue');
    expect(freshSession.initialMessages[0].content).toContain('Current diff:\nTest diff');
  });

  it('calls the model provider with context about the issue', async () => {
    await handleCompaction(
      mockProvider,
      'gemma',
      tempDir,
      'System prompt',
      'Fix a bug',
      'diff content',
      ['file1.ts', 'file2.ts'],
    );

    expect(mockProvider.complete).toHaveBeenCalled();
    const mockFn = mockProvider.complete as unknown as ReturnType<typeof vi.fn>;
    const callArg = mockFn.mock.calls[0][0] as { messages: Array<{ content: string }> };
    expect(callArg.messages).toBeDefined();
    expect(callArg.messages[0].content).toContain('Issue goal: Fix a bug');
    expect(callArg.messages[0].content).toContain('file1.ts, file2.ts');
  });
});
