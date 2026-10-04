/**
 * Rolling frame counter behind `window.__genesis`. Pure so it can be unit
 * tested without a WebGL context.
 */
export interface FrameStatsSnapshot {
  frames: number;
  fps: number;
}

export class FrameStats {
  private frames = 0;
  private fps = 0;
  private windowStart: number | null = null;
  private windowFrames = 0;

  /** @param windowMs how long to average over before publishing a new fps. */
  constructor(private readonly windowMs = 500) {}

  /** Record one rendered frame at `nowMs` (e.g. performance.now()). */
  tick(nowMs: number): FrameStatsSnapshot {
    this.frames += 1;
    if (this.windowStart === null) {
      this.windowStart = nowMs;
    } else {
      this.windowFrames += 1;
      const elapsed = nowMs - this.windowStart;
      if (elapsed >= this.windowMs) {
        this.fps = Math.round((this.windowFrames * 1000) / elapsed);
        this.windowStart = nowMs;
        this.windowFrames = 0;
      }
    }
    return { frames: this.frames, fps: this.fps };
  }
}
