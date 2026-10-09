/**
 * Telling a full check that failed on load from one that failed on the code.
 *
 * On 2026-10-09 every worker's verify failed for hours on timeouts: real-git tests that ran past
 * their limit, and vitest's own "Timeout calling onTaskUpdate" when the PC was busy. Workers spent
 * whole rounds (one Opus round two hours) debugging the factory instead of their ticket. A failure
 * that is only timeouts, in tests this ticket did not change, is re-run alone instead.
 */

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** Timeouts: what a busy machine does to a test run. */
const LOAD_SIGNALS = [/Timeout calling "\w+"/, /Test timed out in \d+ ?ms/, /Hook timed out in \d+ ?ms/];

/** Signs the code itself is wrong: a failed expectation, a type or lint error, a crash. */
const CODE_SIGNALS = [
  /AssertionError/,
  /\bExpected:/,
  /\bReceived:/,
  /error TS\d+/,
  /\d+ problems? \(\d+ errors?/,
  /SyntaxError/,
  /ReferenceError/,
  /TypeError/,
  /Cannot find module/,
  /Snapshot .* mismatched/,
  /Build failed/i,
];

/** The test files vitest lists as failed ("FAIL  src/a.test.ts > ..."), with forward slashes. */
export function failedTestFiles(output: string): string[] {
  const clean = output.replace(ANSI, '');
  const files = new Set<string>();
  for (const match of clean.matchAll(/FAIL\s+(?:\|[^|]*\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)/g)) {
    files.add(match[1]!.replace(/\\/g, '/'));
  }
  return [...files];
}

/**
 * Whether a failed check failed only on load: it shows a timeout, no sign the code is wrong, and
 * none of the failed test files is one this ticket changed (paths relative to the repo root; a
 * client test is listed relative to client/).
 */
export function loadOnlyFailure(output: string, changedFiles: string[]): boolean {
  const clean = output.replace(ANSI, '');
  if (!LOAD_SIGNALS.some((signal) => signal.test(clean))) return false;
  if (CODE_SIGNALS.some((signal) => signal.test(clean))) return false;
  const changed = changedFiles.map((file) => file.replace(/\\/g, '/'));
  return !failedTestFiles(clean).some((file) => changed.some((path) => path === file || path.endsWith(`/${file}`)));
}
