/**
 * Handoff note file I/O and session management.
 *
 * When a local model's context fills to 70%, the orchestrator generates a
 * handoff note, writes it to the worktree, and starts a fresh session that
 * includes the note so the model can pick up where it left off.
 */

import { promises as fs } from 'fs';
import { join } from 'path';
import type { HandoffNote } from './context.js';

/**
 * Write a handoff note to a file in the worktree.
 *
 * Returns the path where the note was written.
 */
export async function writeHandoffNote(
  worktreePath: string,
  note: HandoffNote,
): Promise<string> {
  const notesDir = join(worktreePath, '.genesis');
  const notesPath = join(notesDir, 'handoff.json');

  await fs.mkdir(notesDir, { recursive: true });
  await fs.writeFile(notesPath, JSON.stringify(note, null, 2), 'utf-8');

  return notesPath;
}

/**
 * Read a handoff note from the worktree if it exists.
 *
 * Returns the note if found, or undefined if the file does not exist.
 */
export async function readHandoffNote(
  worktreePath: string,
): Promise<HandoffNote | undefined> {
  const notesPath = join(worktreePath, '.genesis', 'handoff.json');

  try {
    const content = await fs.readFile(notesPath, 'utf-8');
    return JSON.parse(content) as HandoffNote;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Build a system prompt for a fresh session that includes a handoff note.
 *
 * The prompt structures the note so the model understands the continuity.
 */
export function buildSessionPromptWithNote(
  basePrompt: string,
  note: HandoffNote,
): string {
  return `${basePrompt}

## Handoff Note (continuation from previous session)

Timestamp: ${note.timestamp}
Goal: ${note.goal}
Files changed: ${note.filesChanged.join(', ') || '(none yet)'}

### What is working well:
${note.whatWorks}

### What failed:
${note.whatFailed}

### Next step:
${note.nextStep}`;
}
