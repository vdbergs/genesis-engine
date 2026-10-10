/**
 * The CEO's lunch controller: what the CEO tick needs to take a lunch break on its own.
 * `check` asks `decideLunch` with the live counts, `start` announces and drains, and `back`
 * posts the back-from-lunch (or rollback) message once the new process has settled.
 */
import { boardColumn } from '../board/index.js';
import type { GenesisConfig } from '../config/types.js';
import { decideLunch, lunchSettings, type LunchBusy, type LunchDecision } from '../lunch/index.js';
import { postBackFromLunch, startLunch, type LunchDeps } from '../lunch/announce.js';
import { LunchStateStore } from '../lunch/state.js';
import type { PendingState } from '../pending/index.js';

/**
 * What is going on on the board right now, for decideLunch. A ticket labelled genesis:approved is
 * merging, and only merging (boardColumn files it under critic-review too).
 */
export function lunchBusy(items: Array<Parameters<typeof boardColumn>[0]>, flights: Array<{ status: string }>): LunchBusy {
  const isMerging = (item: Parameters<typeof boardColumn>[0]): boolean =>
    item.state !== 'closed' && item.labels.includes('genesis:approved');
  const merging = items.filter(isMerging).length;
  const columns = items.filter((item) => !isMerging(item)).map((item) => boardColumn(item));
  const count = (...wanted: string[]): number => columns.filter((c) => wanted.includes(c)).length;
  return {
    review: count('review'),
    critic: count('critic-review'),
    qa: count('qa'),
    running: count('planning', 'plan-review', 'in-progress'),
    merging,
    flights: flights.filter((flight) => flight.status === 'boarding').length,
  };
}

/** Long enough for the start script's check (and a rollback) to finish before the new build speaks. */
export const DEFAULT_LUNCH_SETTLE_MS = 5 * 60_000;

export interface LunchController {
  check(): Promise<LunchDecision>;
  start(reason: string): Promise<void>;
  back(): Promise<void>;
}

export interface LunchControllerOptions {
  deps: LunchDeps;
  config: Pick<GenesisConfig, 'lunch'>;
  pending: { refresh(): Promise<PendingState> };
  /** What is going on right now: tickets in review, critic and QA, merges, flights in the air. */
  busy: () => LunchBusy;
  /** How long this process must have been up before it posts after a restart. */
  settleMs?: number;
  now?: () => number;
}

export function createLunchController(options: LunchControllerOptions): LunchController {
  const { deps, config, pending, busy, settleMs = DEFAULT_LUNCH_SETTLE_MS } = options;
  const now = options.now ?? Date.now;
  const bootedAt = now();
  const state = new LunchStateStore(deps.stateDir);

  return {
    async check() {
      return decideLunch({
        now: now(),
        pending: await pending.refresh(),
        lastLunchAt: state.read()?.startedAt ?? null,
        busy: busy(),
        lunch: lunchSettings(config),
      });
    },
    async start(reason) {
      await startLunch(
        {
          ...deps,
          tickets: async () => {
            const changes = (await pending.refresh()).changes;
            return [...new Set(changes.flatMap((change) => (change.ticket === null ? [] : [change.ticket])))];
          },
        },
        reason,
      );
    },
    async back() {
      if (now() - bootedAt < settleMs) return;
      await postBackFromLunch(deps);
    },
  };
}
