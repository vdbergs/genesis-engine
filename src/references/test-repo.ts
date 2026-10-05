import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** Shared by the real-git reference tests, which are split over files so they run in parallel. */
export const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('data'),
]);

const env = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};

export const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

export interface TestRepo {
  dir: string;
  origin: string;
  repo: string;
  cleanup(): void;
}

/** A bare `origin` and a clone holding reference 01 on `main`. */
export function makeTestRepo(): TestRepo {
  Object.assign(process.env, env);
  const dir = mkdtempSync(join(tmpdir(), 'ref-'));
  const origin = join(dir, 'origin.git');
  const repo = join(dir, 'repo');
  git(dir, 'init', '--bare', '-b', 'main', origin);
  git(dir, 'clone', origin, repo);
  git(repo, 'checkout', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'visual', 'references'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'visual', 'references', '01-first.png'), PNG);
  writeFileSync(join(repo, 'docs', 'visual', 'references', '01-first.md'), '# First\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  git(repo, 'push', '-u', 'origin', 'main');
  return { dir, origin, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
