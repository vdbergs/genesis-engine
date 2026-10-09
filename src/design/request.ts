import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Folder a worker leaves a design request in; the artist's delivered files land in its `out/` subfolder. */
export const DESIGN_REQUEST_DIR = '.genesis-design';

/** Subfolder of {@link DESIGN_REQUEST_DIR} the finished design is copied into. */
export const DESIGN_OUTPUT_SUBDIR = 'out';

export interface WorkerDesignRequest {
  title: string;
  need: string;
  why: string;
  /** Also file the design to the review inbox for the owner's opinion. */
  askOwner: boolean;
}

/**
 * Reads the design request a worker left in `.genesis-design/request.json`
 * (`{ title, need, why, askOwner }`) and removes the file. A delivered design in `out/` stays.
 * Undefined when there is no usable request.
 */
export function collectDesignRequest(worktree: string): WorkerDesignRequest | undefined {
  const file = join(worktree, DESIGN_REQUEST_DIR, 'request.json');
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
    const title = text(raw.title);
    const need = text(raw.need);
    if (!title || !need) throw new Error('request.json needs title and need');
    return { title, need, why: text(raw.why), askOwner: raw.askOwner === true };
  } catch (error) {
    console.warn(`Skipping design request: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  } finally {
    rmSync(file, { force: true });
  }
}
