import type { WorldStore } from '../data/store';
import { TOUR_LENGTH_MS, TOUR_STEPS, playStep, tourSnapshot, type TourStep } from './tour';
import { END_CAPTION, START_CAPTION, stepCaption } from './captions';

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 16;

/** The `?speed=` value, clamped; 1 when absent or not a number. */
export function parseSpeed(value: string | null): number {
  const n = value === null ? NaN : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, n));
}

export interface TourCurrent {
  /** Steps played so far (0 before the first). */
  played: number;
  caption: string;
}

/**
 * Plays the tour's steps on a clock the caller drives: `tick` with the real ms since the last
 * call. No timers, so tests and the render loop control time. Pausing freezes the clock, so
 * no step plays and the world stops changing.
 */
export class TourPlayer {
  paused = false;
  speed: number;
  errors: string[] = [];
  /** Simulated ms since the tour (re)started. */
  time = 0;
  private played = 0;
  private last: TourStep | null = null;
  private origin = 0;
  private lastStamp = 0;
  private listeners = new Set<() => void>();
  private readonly steps: TourStep[];

  constructor(
    private readonly store: WorldStore,
    speed = 1,
    private readonly clock: () => number = Date.now,
    steps: readonly TourStep[] = TOUR_STEPS,
  ) {
    this.speed = speed;
    this.steps = [...steps].sort((a, b) => a.at - b.at);
    this.begin();
  }

  get finished(): boolean {
    return this.time >= TOUR_LENGTH_MS && this.played >= this.steps.length;
  }

  get current(): TourCurrent {
    if (this.finished) return { played: this.played, caption: END_CAPTION };
    if (!this.last) return { played: 0, caption: START_CAPTION };
    return { played: this.played, caption: stepCaption(this.last) };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Advance by `realDeltaMs` of real time (scaled by speed), playing the next step if due (one per tick, so each caption shows). */
  tick(realDeltaMs: number): void {
    if (this.paused || this.finished) return;
    this.advanceTo(this.time + Math.max(0, realDeltaMs) * this.speed, 1);
  }

  /** Jump to the next step and play it (to the end of the tour after the last one). */
  step(): void {
    if (this.finished) return;
    const next = this.steps[this.played];
    this.advanceTo(next ? next.at : TOUR_LENGTH_MS);
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.emit();
  }

  /** Start over: a fresh world, the clock at zero; pause and speed are left alone. */
  restart(): void {
    this.begin();
    this.emit();
  }

  private begin(): void {
    this.time = 0;
    this.played = 0;
    this.last = null;
    this.errors = [];
    // Timestamps only grow, so the town never mistakes new events for old ones.
    this.origin = Math.max(this.clock(), this.lastStamp + 1);
    this.lastStamp = this.origin;
    this.store.reset();
    this.store.applySnapshot(tourSnapshot(this.origin));
    this.store.setConnection('offline', 'fixture');
  }

  private advanceTo(time: number, maxSteps = Infinity): void {
    const before = this.played;
    this.time = Math.min(time, TOUR_LENGTH_MS);
    for (let next = this.steps[this.played]; next && next.at <= this.time && this.played - before < maxSteps; next = this.steps[this.played]) {
      const now = this.origin + next.at;
      this.lastStamp = Math.max(this.lastStamp, now + 1);
      const error = playStep(this.store, next, now);
      if (error) {
        this.errors.push(error);
        console.error(`tour: ${error}`);
      }
      this.last = next;
      this.played += 1;
    }
    if (this.played !== before || this.finished) this.emit();
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}
