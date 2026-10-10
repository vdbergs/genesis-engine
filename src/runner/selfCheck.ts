/** One run of a planned self-check command: the folder (relative to the worktree) and the arguments after the program. */
export interface SelfCheckRun {
  cwd: string;
  args: string[];
}

const CLIENT_PREFIX = 'client/';

const isClientPath = (token: string): boolean => token.startsWith(CLIENT_PREFIX);
const isPath = (token: string): boolean => !token.startsWith('-') && (/[/\\]/.test(token) || /\.[cm]?[jt]sx?$/.test(token));

/**
 * Split a planned command's arguments into runs per folder. Paths under client/ run in client/
 * (made relative to it); other paths run at the root. A mixed command gives one run per folder.
 * Flags and words (`run`) stay in every run.
 */
export function splitSelfCheck(rest: string[]): SelfCheckRun[] {
  if (!rest.some(isClientPath)) return [{ cwd: '.', args: rest }];
  const runs: SelfCheckRun[] = [];
  const rootArgs = rest.filter((token) => !isClientPath(token));
  if (rootArgs.some(isPath)) runs.push({ cwd: '.', args: rootArgs });
  const clientArgs = rest.filter((token) => isClientPath(token) || !isPath(token)).map((token) => (isClientPath(token) ? token.slice(CLIENT_PREFIX.length) : token));
  runs.push({ cwd: 'client', args: clientArgs });
  return runs;
}

/** True when the runner found no test file: the plan named a test that does not exist. */
export function isNoTestFiles(output: string): boolean {
  return /No test files found/i.test(output);
}
