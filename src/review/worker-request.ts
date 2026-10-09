import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_MAX_FILE_BYTES, REVIEW_MAX_FILES, reviewFileType, safeReviewFileName } from './store.js';

/** The folder a worker leaves in its worktree to ask the owner for a review. */
export const REVIEW_REQUEST_DIR = '.genesis-review';

export interface WorkerReviewRequest {
  title: string;
  question: string;
  blocking: boolean;
  files: { name: string; data: Buffer }[];
}

/**
 * Reads the review request a worker left in `.genesis-review/` (`request.json` with
 * `{ title, question, blocking }`, plus visuals), then removes the folder so it never reaches a
 * diff. Undefined when there is no usable request. Files that are not allowed are skipped.
 */
export function collectReviewRequest(worktree: string): WorkerReviewRequest | undefined {
  const dir = join(worktree, REVIEW_REQUEST_DIR);
  if (!existsSync(dir)) return undefined;
  try {
    return readRequest(dir);
  } catch (error) {
    console.warn(`Skipping the review request: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readRequest(dir: string): WorkerReviewRequest {
  const raw = JSON.parse(readFileSync(join(dir, 'request.json'), 'utf8')) as Record<string, unknown>;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!title || !question) throw new Error('request.json needs a title and a question');
  const files: WorkerReviewRequest['files'] = [];
  for (const name of readdirSync(dir).sort()) {
    if (files.length >= REVIEW_MAX_FILES) break;
    if (safeReviewFileName(name) !== name || !reviewFileType(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > REVIEW_MAX_FILE_BYTES) continue;
    files.push({ name, data: readFileSync(path) });
  }
  return { title, question, blocking: raw.blocking === true, files };
}
