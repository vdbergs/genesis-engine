import { describe, expect, it } from 'vitest';
import { QualitySettings } from './quality-settings';

describe('QualitySettings', () => {
  it('starts in high quality', () => {
    const settings = new QualitySettings();
    expect(settings.getQuality()).toBe('high');
  });

  it('stays high when fps is above threshold', () => {
    const settings = new QualitySettings();
    expect(settings.updateFromFps(60, 0)).toBe(false);
    expect(settings.updateFromFps(50, 16)).toBe(false);
    expect(settings.getQuality()).toBe('high');
  });

  it('switches to low after 3 seconds of fps below 45', () => {
    const settings = new QualitySettings();
    let changed = false;

    // Start at high fps
    expect(settings.getQuality()).toBe('high');

    // Drop below 45 fps
    changed = settings.updateFromFps(30, 0);
    expect(changed).toBe(false);
    expect(settings.getQuality()).toBe('high');

    // 1.5 seconds later: still high
    changed = settings.updateFromFps(30, 1500);
    expect(changed).toBe(false);
    expect(settings.getQuality()).toBe('high');

    // 3+ seconds later: switch to low
    changed = settings.updateFromFps(30, 3000);
    expect(changed).toBe(true);
    expect(settings.getQuality()).toBe('low');
  });

  it('resets low-fps timer when fps recovers above threshold', () => {
    const settings = new QualitySettings();

    // Drop below 45 fps
    settings.updateFromFps(30, 0);
    settings.updateFromFps(30, 1500);

    // Recover to good fps
    const changed = settings.updateFromFps(60, 2000);
    expect(changed).toBe(false);
    expect(settings.getQuality()).toBe('high');

    // Low fps again: timer resets, need another 3 seconds
    settings.updateFromFps(30, 2500);
    const stillHigh = settings.updateFromFps(30, 5000);
    expect(stillHigh).toBe(false);
    expect(settings.getQuality()).toBe('high');

    // After 3 seconds of low fps from t=2500, at t=5500 it should switch
    const nowLow = settings.updateFromFps(30, 5500);
    expect(nowLow).toBe(true);
    expect(settings.getQuality()).toBe('low');
  });
});
