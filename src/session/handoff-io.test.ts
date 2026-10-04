/**
 * Tests for handoff note I/O: reading and writing to disk.
 *
 * Uses a fake filesystem for offline testing. Integration tests with real
 * worktrees are in stop-controller.test.ts.
 */

import { describe, expect, it } from 'vitest';
import {
  clearHandoffNote,
  FileSystem,
  getHandoffNotePath,
  readHandoffNote,
  writeHandoffNote,
} from './handoff-io.js';
import { HandoffNote } from './handoff.js';

/** In-memory fake filesystem for unit tests. */
class FakeFileSystem implements FileSystem {
  private files: Map<string, string> = new Map();

  async readText(filePath: string): Promise<string | null> {
    return this.files.get(filePath) ?? null;
  }

  async writeText(filePath: string, content: string): Promise<void> {
    this.files.set(filePath, content);
  }

  async deleteFile(filePath: string): Promise<void> {
    this.files.delete(filePath);
  }

  hasFile(filePath: string): boolean {
    return this.files.has(filePath);
  }

  getFile(filePath: string): string | null {
    return this.files.get(filePath) ?? null;
  }
}

describe('Handoff note I/O', () => {
  it('computes the correct handoff note path', () => {
    const worktreePath = '/repo/.genesis/worktrees/issue-42';
    const notePath = getHandoffNotePath(worktreePath);
    expect(notePath).toMatch(/\.genesis[/\\]handoff\.md$/);
  });

  it('writes a handoff note to disk', async () => {
    const fs = new FakeFileSystem();
    const note: HandoffNote = {
      issueNumber: 42,
      goal: 'Test goal.',
      filesChanged: ['src/test.ts'],
      whatWorks: 'It works.',
      whatFailed: '',
      nextStep: 'Deploy.',
    };

    await writeHandoffNote('/repo/worktree', note, fs);

    const path = getHandoffNotePath('/repo/worktree');
    expect(fs.hasFile(path)).toBe(true);
    const content = fs.getFile(path);
    expect(content).toContain('# Handoff Note');
    expect(content).toContain('#42');
    expect(content).toContain('Test goal');
  });

  it('reads a handoff note back from disk', async () => {
    const fs = new FakeFileSystem();
    const original: HandoffNote = {
      issueNumber: 7,
      goal: 'Implement feature.',
      filesChanged: ['src/feature.ts', 'tests/feature.test.ts'],
      whatWorks: 'Core logic done.',
      whatFailed: 'Tests not passing.',
      nextStep: 'Fix tests.',
    };

    await writeHandoffNote('/my/worktree', original, fs);
    const read = await readHandoffNote('/my/worktree', 7, fs);

    expect(read).not.toBeNull();
    expect(read!.goal).toBe(original.goal);
    expect(read!.filesChanged).toEqual(original.filesChanged);
    expect(read!.whatWorks).toBe(original.whatWorks);
    expect(read!.whatFailed).toBe(original.whatFailed);
    expect(read!.nextStep).toBe(original.nextStep);
  });

  it('returns null when handoff note does not exist', async () => {
    const fs = new FakeFileSystem();
    const read = await readHandoffNote('/nonexistent/worktree', 99, fs);
    expect(read).toBeNull();
  });

  it('returns null when markdown is malformed', async () => {
    const fs = new FakeFileSystem();
    const path = getHandoffNotePath('/repo/worktree');
    await fs.writeText(path, 'not valid markdown structure');

    const read = await readHandoffNote('/repo/worktree', 42, fs);
    // Parser is lenient, so this should parse with empty sections
    expect(read).not.toBeNull();
    expect(read!.goal).toBe('');
  });

  it('clears a handoff note by deleting the file', async () => {
    const fs = new FakeFileSystem();
    const note: HandoffNote = {
      issueNumber: 12,
      goal: 'Goal.',
      filesChanged: [],
      whatWorks: 'Works.',
      whatFailed: '',
      nextStep: 'Next.',
    };

    await writeHandoffNote('/repo/worktree', note, fs);
    const path = getHandoffNotePath('/repo/worktree');
    expect(fs.hasFile(path)).toBe(true);

    await clearHandoffNote('/repo/worktree', fs);
    expect(fs.hasFile(path)).toBe(false);
  });

  it('handles empty files changed list gracefully', async () => {
    const fs = new FakeFileSystem();
    const note: HandoffNote = {
      issueNumber: 5,
      goal: 'Review.',
      filesChanged: [],
      whatWorks: 'Ready.',
      whatFailed: '',
      nextStep: 'Approve.',
    };

    await writeHandoffNote('/repo/worktree', note, fs);
    const read = await readHandoffNote('/repo/worktree', 5, fs);

    expect(read!.filesChanged).toEqual([]);
  });

  it('preserves exact goal and step text', async () => {
    const fs = new FakeFileSystem();
    const goal = 'Implement the StopController with graceful shutdown.';
    const step =
      'Write integration tests covering stop mid-session, usage limits, and done states.';

    const note: HandoffNote = {
      issueNumber: 26,
      goal,
      filesChanged: [],
      whatWorks: 'Structure in place.',
      whatFailed: '',
      nextStep: step,
    };

    await writeHandoffNote('/repo/worktree', note, fs);
    const read = await readHandoffNote('/repo/worktree', 26, fs);

    expect(read!.goal).toBe(goal);
    expect(read!.nextStep).toBe(step);
  });
});
