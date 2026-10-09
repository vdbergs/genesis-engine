/**
 * Where the runner reports what the Foreman acts on: worktree setups that failed and full checks
 * that failed (with the files the ticket changed). The Foreman reads them on each check.
 */

import type { CheckFailure, SetupFailure } from './index.js';

/** Paths in a check's output: `src/a/b.ts`, `client/x.tsx`. */
const FILE_PATH = /(?:^|[\s("'`])((?:[\w.-]+\/)+[\w.-]+\.[a-z]{1,5})(?=[:)\s"'`,]|$)/gim;

export function filesIn(output: string): string[] {
  return [...new Set([...output.matchAll(FILE_PATH)].map((m) => m[1]!))].slice(0, 10);
}

export class FailureLog {
  private setups: SetupFailure[] = [];
  /** Latest check failure per ticket, so three failures means three different tickets. */
  private checks = new Map<number, CheckFailure>();

  recordSetup(issue: number, error: string, holders?: number[]): void {
    this.setups.push({ issue, error, ...(holders && { holders }) });
  }

  recordCheck(failure: CheckFailure): void {
    this.checks.set(failure.issue, failure);
  }

  /** The ticket's check passed or it merged: its failure no longer counts. */
  clearCheck(issue: number): void {
    this.checks.delete(issue);
  }

  /** Setup failures since the last call. */
  takeSetups(): SetupFailure[] {
    const taken = this.setups;
    this.setups = [];
    return taken;
  }

  checkFailures(): CheckFailure[] {
    return [...this.checks.values()];
  }
}
