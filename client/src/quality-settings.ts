/**
 * Quality settings manager: tracks FPS and auto-switches from high to low
 * when fps stays under 45 for 3 seconds.
 */

export type Quality = 'high' | 'low';

export class QualitySettings {
  private quality: Quality = 'high';
  private lowFpsStartTime: number | null = null;
  private readonly lowFpsThreshold = 45;
  private readonly lowFpsDuration = 3000; // milliseconds

  /** Get current quality setting. */
  getQuality(): Quality {
    return this.quality;
  }

  /** Update quality based on current FPS; returns true if quality changed. */
  updateFromFps(fps: number, nowMs: number): boolean {
    const previousQuality = this.quality;

    if (fps < this.lowFpsThreshold) {
      if (this.lowFpsStartTime === null) {
        this.lowFpsStartTime = nowMs;
      } else if (nowMs - this.lowFpsStartTime >= this.lowFpsDuration) {
        this.quality = 'low';
        this.lowFpsStartTime = null;
      }
    } else {
      this.lowFpsStartTime = null;
    }

    return this.quality !== previousQuality;
  }
}
