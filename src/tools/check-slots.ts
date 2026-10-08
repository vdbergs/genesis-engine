/**
 * A limit on full checks (the verify and the browser tests) running at once on this PC.
 *
 * With every ticket's checks running in the background, ten verifies started together on
 * 2026-10-08 (248 node processes, CPU near 80%), and slow real-git integration tests timed out,
 * failing workers' rounds for code they never touched. A check that waits a minute for a slot is
 * cheaper than a failed round, so checks beyond the limit queue here, oldest first.
 */

export const DEFAULT_PARALLEL_CHECKS = 3;

let limit = DEFAULT_PARALLEL_CHECKS;
let running = 0;
const waiting: Array<() => void> = [];

/** Set how many full checks may run at once (from `tools.max_parallel_checks`). */
export function setParallelChecks(n: number | undefined): void {
  limit = Math.max(1, Math.floor(n ?? DEFAULT_PARALLEL_CHECKS));
  drain();
}

/** Checks running now and checks waiting for a slot. */
export function checkSlots(): { limit: number; running: number; waiting: number } {
  return { limit, running, waiting: waiting.length };
}

function drain(): void {
  while (running < limit && waiting.length > 0) {
    running += 1;
    waiting.shift()!();
  }
}

/**
 * Run `fn` once a slot is free. `onWait` is called (once) when the check has to queue, e.g.
 * to tell the staff board "Waiting for a test slot".
 */
export async function withCheckSlot<T>(
  fn: () => Promise<T>,
  onWait?: (state: { running: number; waiting: number }) => void,
  onStart?: () => void,
): Promise<T> {
  if (running < limit) {
    running += 1;
  } else {
    onWait?.({ running, waiting: waiting.length + 1 });
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  // Said every time, so a "waiting" line on the staff board is always followed by "running".
  onStart?.();
  try {
    return await fn();
  } finally {
    running -= 1;
    drain();
  }
}
