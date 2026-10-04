/**
 * Tests for handoff note I/O.
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { mkdtemp, rmdir } from 'fs/promises';
import { tmpdir } from 'os';
import type { HandoffNote } from './context.js';
import {
  writeHandoffNote,
  readHandoffNote,
  buildSessionPromptWithNote,
} from './handoff.js';

describe('Handoff notes', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'genesis-test-'));
  });

  afterEach(async () => {
    await rmdir(tempDir, { recursive: true });
  });

  it('writes a handoff note to .genesis/handoff.json', async () => {
    const note: HandoffNote = {
      timestamp: '2026-10-04T10:30:00Z',
      goal: 'Fix TypeScript errors in Ollama adapter',
      filesChanged: ['src/providers/ollama.ts', 'src/providers/context.ts'],
      whatWorks: 'Token counting is accurate',
      whatFailed: 'num_ctx was not being sent to Ollama',
      nextStep: 'Add options field to OllamaChatRequest',
    };

    const path = await writeHandoffNote(tempDir, note);

    expect(path).toBe(join(tempDir, '.genesis', 'handoff.json'));
    const content = await fs.readFile(path, 'utf-8');
    const read = JSON.parse(content) as HandoffNote;
    expect(read.goal).toBe('Fix TypeScript errors in Ollama adapter');
    expect(read.filesChanged).toEqual([
      'src/providers/ollama.ts',
      'src/providers/context.ts',
    ]);
  });

  it('creates the .genesis directory if it does not exist', async () => {
    const note: HandoffNote = {
      timestamp: '2026-10-04T10:30:00Z',
      goal: 'Test',
      filesChanged: [],
      whatWorks: 'everything',
      whatFailed: 'nothing',
      nextStep: 'continue',
    };

    await writeHandoffNote(tempDir, note);

    const genesisDir = join(tempDir, '.genesis');
    const stat = await fs.stat(genesisDir);
    expect(stat.isDirectory()).toBe(true);
  });

  it('reads an existing handoff note', async () => {
    const note: HandoffNote = {
      timestamp: '2026-10-04T11:00:00Z',
      goal: 'Implement handoff notes',
      filesChanged: ['src/providers/handoff.ts'],
      whatWorks: 'File I/O',
      whatFailed: 'nothing yet',
      nextStep: 'Write tests',
    };

    await writeHandoffNote(tempDir, note);
    const read = await readHandoffNote(tempDir);

    expect(read).toEqual(note);
  });

  it('returns undefined if no handoff note exists', async () => {
    const read = await readHandoffNote(tempDir);
    expect(read).toBeUndefined();
  });

  it('builds a session prompt with a handoff note', () => {
    const basePrompt = 'You are a coding assistant.';
    const note: HandoffNote = {
      timestamp: '2026-10-04T10:30:00Z',
      goal: 'Fix a bug',
      filesChanged: ['src/bug.ts'],
      whatWorks: 'Error handling is solid',
      whatFailed: 'Null check was missing',
      nextStep: 'Add null check on line 42',
    };

    const prompt = buildSessionPromptWithNote(basePrompt, note);

    expect(prompt).toContain('You are a coding assistant.');
    expect(prompt).toContain('Handoff Note (continuation from previous session)');
    expect(prompt).toContain('Goal: Fix a bug');
    expect(prompt).toContain('Files changed: src/bug.ts');
    expect(prompt).toContain('What is working well:\nError handling is solid');
    expect(prompt).toContain('What failed:\nNull check was missing');
    expect(prompt).toContain('Next step:\nAdd null check on line 42');
  });

  it('handles empty files changed list in prompt', () => {
    const basePrompt = 'Test';
    const note: HandoffNote = {
      timestamp: '2026-10-04T10:30:00Z',
      goal: 'Test',
      filesChanged: [],
      whatWorks: 'ok',
      whatFailed: 'nothing',
      nextStep: 'continue',
    };

    const prompt = buildSessionPromptWithNote(basePrompt, note);

    expect(prompt).toContain('Files changed: (none yet)');
  });
});
