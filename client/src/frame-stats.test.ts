import { describe, expect, it } from 'vitest';
import { FrameStats } from './frame-stats';

describe('FrameStats', () => {
  it('counts every frame and reports 0 fps until a window completes', () => {
    const stats = new FrameStats(500);
    expect(stats.tick(0)).toEqual({ frames: 1, fps: 0 });
    expect(stats.tick(16)).toEqual({ frames: 2, fps: 0 });
  });

  it('averages fps over the window', () => {
    const stats = new FrameStats(500);
    let last = stats.tick(0);
    // 30 more frames at a steady 60 fps.
    for (let i = 1; i <= 30; i++) last = stats.tick((i * 1000) / 60);
    expect(last).toEqual({ frames: 31, fps: 60 });
  });

  it('keeps the last fps between windows and updates when the rate drops', () => {
    const stats = new FrameStats(500);
    stats.tick(0);
    for (let i = 1; i <= 30; i++) stats.tick((i * 1000) / 60);
    // Next window runs at 30 fps: mid-window still shows the old value.
    const t0 = 500;
    for (let i = 1; i <= 7; i++) stats.tick(t0 + (i * 1000) / 30);
    expect(stats.tick(t0 + (8 * 1000) / 30).fps).toBe(60);
    for (let i = 9; i <= 14; i++) stats.tick(t0 + (i * 1000) / 30);
    expect(stats.tick(t0 + (15 * 1000) / 30).fps).toBe(30);
  });
});
