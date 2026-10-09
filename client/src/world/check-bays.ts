/**
 * The check bays and their queue, as pure state: which full checks hold a bay and which wait for
 * one, in the order they queued. No three.js in here.
 */

/** The full-check slots, as bays. Matches `DEFAULT_PARALLEL_CHECKS` (src/tools/check-slots.ts). */
export const CHECK_BAYS = 3;
/** Cars drawn in the queue; the rest still count, but stand out of sight. */
export const CHECK_QUEUE_CAP = 5;
/** Ended checks remembered, so a repeated event for one cannot bring it back. */
const REMEMBERED = 200;

/** One check: its id pairs its events; `ticket` is absent for a flight's own verify. */
export interface CheckCar {
  id: number;
  ticket?: number;
}

/** A check-slot event, as the server sends it. */
export interface CheckSlotChange {
  phase: 'queued' | 'started' | 'ended';
  id: number;
  ticket?: number;
}

export interface CheckBaysView {
  /** `CHECK_BAYS` entries: the check holding each bay, or null when it is free. */
  bays: (CheckCar | null)[];
  /** Waiting checks, the first to run first. */
  queue: CheckCar[];
  /** Bays in use, never more than `CHECK_BAYS`. */
  occupied: number;
}

export class CheckBays {
  private bays: (CheckCar | null)[] = Array.from({ length: CHECK_BAYS }, () => null);
  private queue: CheckCar[] = [];
  private readonly ended = new Set<number>();

  /**
   * A check queued, took a slot or gave it back. Repeats are harmless. When a bay frees, the first
   * queued car moves in at once; the `started` event that follows for it changes nothing.
   */
  apply(change: CheckSlotChange): void {
    const { phase, id } = change;
    const car: CheckCar = change.ticket === undefined ? { id } : { id, ticket: change.ticket };
    if (phase === 'ended') {
      this.end(id);
      return;
    }
    if (this.ended.has(id) || this.bays.some((b) => b?.id === id)) return;
    if (phase === 'queued') {
      if (!this.queue.some((q) => q.id === id)) this.queue.push(car);
      return;
    }
    // Started: it leaves the queue from wherever it stood, and takes the first free bay.
    const at = this.queue.findIndex((q) => q.id === id);
    const free = this.bays.indexOf(null);
    if (free === -1) {
      // More checks run than there are bays (a raised `max_parallel_checks`): it keeps waiting in view.
      if (at === -1) this.queue.unshift(car);
      return;
    }
    if (at !== -1) this.queue.splice(at, 1);
    this.bays[free] = car;
  }

  private end(id: number): void {
    this.ended.add(id);
    if (this.ended.size > REMEMBERED) this.ended.delete(this.ended.values().next().value as number);
    const bay = this.bays.findIndex((b) => b?.id === id);
    if (bay === -1) {
      this.queue = this.queue.filter((q) => q.id !== id);
      return;
    }
    this.bays[bay] = this.queue.shift() ?? null;
  }

  view(): CheckBaysView {
    return {
      bays: [...this.bays],
      queue: [...this.queue],
      occupied: this.bays.filter((b) => b !== null).length,
    };
  }
}
