/**
 * Audit schedule: runs an audit every `audit.interval_minutes`.
 *
 * The clock starts when the schedule is created, so the first audit runs one interval after
 * startup (a restart does not audit at once). The attempt time is recorded before the run, so a
 * failing run is logged and not retried until the next interval.
 */

export interface AuditScheduleOptions {
  /** Runs one audit over the period `[since, now)`. */
  runAudit: (since: number) => Promise<unknown>;
  intervalMs: number;
  /** Poll interval in ms (default 60s). */
  pollMs?: number;
  now?: () => number;
  isDraining?: () => boolean;
  /** Whether Claude work is paused (usage limits). */
  isPaused?: () => boolean;
  log?: (line: string) => void;
}

export interface AuditSchedule {
  /** Check once now and run an audit when one is due; a no-op after stop(). */
  wake(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export function createAuditSchedule(options: AuditScheduleOptions): AuditSchedule {
  const { runAudit, intervalMs, pollMs = 60_000, now = Date.now, isDraining, isPaused, log = console.log } = options;
  let lastRunAt = now();
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();
  let stopped = false;

  const runOnce = async (): Promise<void> => {
    if (stopped || isDraining?.() || isPaused?.()) return;
    const at = now();
    if (at - lastRunAt < intervalMs) return;
    const since = lastRunAt;
    lastRunAt = at;
    try {
      await runAudit(since);
    } catch (error) {
      log(`Audit: run failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // Runs are chained so two wakes never audit at once.
  const wake = (): Promise<void> => {
    running = running.then(runOnce);
    return running;
  };

  return {
    wake,
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => void wake(), pollMs);
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await running;
    },
  };
}
