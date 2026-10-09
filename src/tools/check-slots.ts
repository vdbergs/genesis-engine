/**
 * A limit on full checks (the verify and the browser tests) running at once on this PC.
 *
 * With every ticket's checks running in the background, ten verifies started together on
 * 2026-10-08 (248 node processes, CPU near 80%), and slow real-git integration tests timed out,
 * failing workers' rounds for code they never touched. A check that waits a minute for a slot is
 * cheaper than a failed round, so checks beyond the limit queue here, oldest first.
 *
 * An exclusive check runs alone: it waits until no other check is running and holds every slot.
 * It re-runs a check that failed only on load timeouts, so the second run gets a quiet machine.
 */

export const DEFAULT_PARALLEL_CHECKS = 3;

/** One check's turn at the slots, as the town draws it. `id` pairs a check's events. */
export interface CheckSlotReport {
  phase: 'queued' | 'started' | 'ended';
  id: number;
  ticket?: number;
}

interface Waiter {
  exclusive: boolean;
  start: () => void;
}

let limit = DEFAULT_PARALLEL_CHECKS;
let nextId = 1;
let reporter: ((report: CheckSlotReport) => void) | undefined;
let running = 0;
let exclusiveRunning = false;
const waiting: Waiter[] = [];

/** Set how many full checks may run at once (from `tools.max_parallel_checks`). */
export function setParallelChecks(n: number | undefined): void {
  limit = Math.max(1, Math.floor(n ?? DEFAULT_PARALLEL_CHECKS));
  drain();
}

/** Where queue, start and end reports go (the event log); undefined stops reporting. */
export function setCheckSlotReporter(report: ((report: CheckSlotReport) => void) | undefined): void {
  reporter = report;
}

/** Checks running now and checks waiting for a slot. */
export function checkSlots(): { limit: number; running: number; waiting: number } {
  return { limit, running, waiting: waiting.length };
}

function canStart(exclusive: boolean): boolean {
  if (exclusiveRunning) return false;
  return exclusive ? running === 0 : running < limit;
}

// Oldest first: a waiting exclusive check holds back the ones behind it, so it is not starved.
function drain(): void {
  while (waiting.length > 0 && canStart(waiting[0]!.exclusive)) {
    const next = waiting.shift()!;
    running += 1;
    if (next.exclusive) exclusiveRunning = true;
    next.start();
  }
}

/**
 * Run `fn` once a slot is free. `onWait` is called (once) when the check has to queue, e.g.
 * to tell the staff board "Waiting for a test slot". With `exclusive`, it runs alone.
 */
export async function withCheckSlot<T>(
  fn: () => Promise<T>,
  onWait?: (state: { running: number; waiting: number }) => void,
  onStart?: () => void,
  ticket?: number,
  options: { exclusive?: boolean } = {},
): Promise<T> {
  const exclusive = options.exclusive === true;
  const id = nextId++;
  const report = (phase: CheckSlotReport['phase']): void =>
    reporter?.({ phase, id, ...(ticket !== undefined ? { ticket } : {}) });
  if (waiting.length === 0 && canStart(exclusive)) {
    running += 1;
    if (exclusive) exclusiveRunning = true;
  } else {
    report('queued');
    onWait?.({ running, waiting: waiting.length + 1 });
    await new Promise<void>((resolve) => waiting.push({ exclusive, start: resolve }));
  }
  // Said every time, so a "waiting" line on the staff board is always followed by "running".
  report('started');
  onStart?.();
  try {
    return await fn();
  } finally {
    running -= 1;
    if (exclusive) exclusiveRunning = false;
    report('ended');
    drain();
  }
}
