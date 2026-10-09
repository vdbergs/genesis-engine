/**
 * What is live: when the orchestrator was built (the mtime of dist/cli.js) and from which commit.
 * `genesis serve` restarts on every build, so what it reads at startup is current.
 */
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildInfo {
  builtAt: number;
  commit: string;
}

export type CommitRunner = (args: string[]) => string;

const git: CommitRunner = (args) => execFileSync('git', args, { encoding: 'utf8' });

/** The short commit of HEAD, or 'unknown' when git cannot say. */
export function readCommit(run: CommitRunner = git): string {
  try {
    return run(['rev-parse', '--short', 'HEAD']).trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function readBuildInfo(
  distDir: string,
  run: CommitRunner = git,
  mtimeOf: (path: string) => number = (path) => statSync(path).mtimeMs,
): BuildInfo {
  let builtAt = 0;
  try {
    builtAt = Math.round(mtimeOf(join(distDir, 'cli.js')));
  } catch {
    // not built from here: leave the time unknown
  }
  return { builtAt, commit: readCommit(run) };
}

// The commit the running web view reports on /api/health; undefined when it is not reachable.
export async function readViewCommit(port = 8790, fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const response = await fetchFn(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
    const health = (await response.json()) as { build?: { commit?: string } };
    return health.build?.commit;
  } catch {
    return undefined;
  }
}
