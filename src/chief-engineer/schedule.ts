/**
 * Schedule: wakes the Chief Engineer alongside the run loop.
 *
 * Every `pollMs` it reads a snapshot and ticks; the engineer itself acts only
 * on new blocked items or when `backstop_minutes` has passed. Each decision is
 * logged with its reason. A failed wake-up is logged and tried again next poll.
 */

import { ChiefEngineer, type DecisionRecord, type Snapshot } from './index.js';

export interface ChiefEngineerScheduleOptions {
  engineer: ChiefEngineer;
  snapshot: () => Promise<Snapshot>;
  pollMs?: number;
  log?: (line: string) => void;
  /** True while Genesis drains for a restart: the engineer starts no new work. */
  isDraining?: () => boolean;
}

export interface ChiefEngineerSchedule {
  /** Wake once now; resolves with the decisions taken. */
  wake(): Promise<DecisionRecord[]>;
  start(): void;
  stop(): Promise<void>;
}

export function describeDecision(record: DecisionRecord): string {
  const detail = record.detail ? ` (${record.detail})` : '';
  return `Chief Engineer: ${record.item.kind} -> ${record.action} [${record.outcome}]: ${record.reason}${detail}`;
}

export function createChiefEngineerSchedule(options: ChiefEngineerScheduleOptions): ChiefEngineerSchedule {
  const { engineer, snapshot, pollMs = 60_000, log = console.log, isDraining } = options;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<DecisionRecord[]> = Promise.resolve([]);
  let pending = 0;
  // Aborted on stop(), so a wake-up waiting on an approval does not hold up shutdown.
  const stopping = new AbortController();

  const wake = (): Promise<DecisionRecord[]> => {
    pending++;
    running = running.then(async () => {
      try {
        // Checked here, not in wake(), so a tick queued before the drain began is skipped too.
        if (isDraining?.()) return [];
        const records = await engineer.tick(await snapshot(), { signal: stopping.signal });
        for (const record of records) log(describeDecision(record));
        return records;
      } catch (error) {
        log(`Chief Engineer: wake-up failed: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      } finally {
        pending--;
      }
    });
    return running;
  };

  return {
    wake,
    start() {
      if (timer !== null) return;
      // Skip a poll while a wake-up is still running, so slow ticks cannot queue up.
      timer = setInterval(() => {
        if (pending === 0) void wake();
      }, pollMs);
      void wake();
    },
    async stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopping.abort();
      await running;
    },
  };
}
