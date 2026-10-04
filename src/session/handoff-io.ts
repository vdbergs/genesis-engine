/**
 * File I/O for handoff notes: reading from and writing to `.genesis/handoff.md`.
 *
 * All I/O is injectable for testing; the default implementation uses the real
 * filesystem. The filesystem interface must never throw; errors are returned
 * as `null` (file missing or unreadable) so callers can implement fallbacks.
 */

import { readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { HandoffNote, formatHandoffNote, parseHandoffNote } from './handoff.js';

/** Filesystem abstraction for dependency injection in tests. */
export interface FileSystem {
  /** Read file as UTF-8; return null if missing or unreadable. */
  readText(filePath: string): Promise<string | null>;
  /** Write UTF-8 file, creating parent directories if needed. */
  writeText(filePath: string, content: string): Promise<void>;
  /** Delete a file; ignore if missing. */
  deleteFile(filePath: string): Promise<void>;
}

/** Default implementation: real filesystem. */
export const RealFileSystem: FileSystem = {
  async readText(filePath: string): Promise<string | null> {
    try {
      return await readFile(filePath, 'utf8');
    } catch {
      return null;
    }
  },

  async writeText(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath);
    // Create parent directories (recursive)
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(filePath, content, 'utf8');
    } catch {
      // Silently fail if unable to write
    }
  },

  async deleteFile(filePath: string): Promise<void> {
    try {
      await rm(filePath, { force: true });
    } catch {
      // Silently ignore deletion errors
    }
  },
};

/** Default path for handoff notes: `.genesis/handoff.md` in the worktree. */
export function getHandoffNotePath(worktreePath: string): string {
  return path.join(worktreePath, '.genesis', 'handoff.md');
}

/** Read a handoff note from disk for an issue. */
export async function readHandoffNote(
  worktreePath: string,
  issueNumber: number,
  fs: FileSystem = RealFileSystem,
): Promise<HandoffNote | null> {
  const filePath = getHandoffNotePath(worktreePath);
  const markdown = await fs.readText(filePath);
  if (markdown === null) {
    return null;
  }
  try {
    return parseHandoffNote(markdown, issueNumber);
  } catch {
    return null;
  }
}

/** Write a handoff note to disk. */
export async function writeHandoffNote(
  worktreePath: string,
  note: HandoffNote,
  fs: FileSystem = RealFileSystem,
): Promise<void> {
  const filePath = getHandoffNotePath(worktreePath);
  const markdown = formatHandoffNote(note);
  await fs.writeText(filePath, markdown);
}

/** Delete a handoff note from disk. */
export async function clearHandoffNote(
  worktreePath: string,
  fs: FileSystem = RealFileSystem,
): Promise<void> {
  const filePath = getHandoffNotePath(worktreePath);
  await fs.deleteFile(filePath);
}
