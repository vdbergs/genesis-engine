/** Tests for the rolling agreement rate the Laya drift watch checks, and the watch's cap on cloud calls. */

import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { LayaDriftWatch, rollingAgreement } from './drift.js';
import type { CloudAnswer, ShadowSink } from './shadow.js';

describe('rollingAgreement', () => {
  it('is null with no entries', () => {
    expect(rollingAgreement([], 5)).toBeNull();
  });

  it('uses every entry when there are fewer than the window', () => {
    expect(rollingAgreement([{ seq: 0, agreed: true }, { seq: 1, agreed: false }], 5)).toBe(0.5);
  });

  it('takes the last N entries by seq, whatever order they come in', () => {
    // In seq order: Y Y N N Y N Y Y. The last 4 are Y N Y Y.
    const entries = [
      { seq: 5, agreed: false },
      { seq: 0, agreed: true },
      { seq: 7, agreed: true },
      { seq: 2, agreed: false },
      { seq: 4, agreed: true },
      { seq: 1, agreed: true },
      { seq: 6, agreed: true },
      { seq: 3, agreed: false },
    ];
    expect(rollingAgreement(entries, 4)).toBe(0.75);
    expect(rollingAgreement(entries, 8)).toBe(5 / 8);
    expect(rollingAgreement(entries, 1)).toBe(1);
    expect(rollingAgreement(entries, 3)).toBe(2 / 3);
  });
});

describe('LayaDriftWatch', () => {
  it('skips a sampled decision while the in-flight cap of cloud calls is running', async () => {
    let release = (): void => {};
    const held = new Promise<CloudAnswer>((resolve) => {
      release = () => resolve({ score: 0.9, risky: true });
    });
    const cloud = { calls: 0, decide: () => ((cloud.calls += 1), held) };
    const sink: ShadowSink = { save: vi.fn() };
    const watch = new LayaDriftWatch({
      cloud,
      sink,
      settings: testConfig().local.laya!,
      rate: 1,
      window: 50,
      minAgreement: 0.85,
      revert: () => ({ ok: true }),
      notify: vi.fn(),
      maxInFlight: 2,
    });
    const issue = { number: 1, title: 'Fix', body: '', labels: [], state: 'open' as const };
    const laya = { status: 'answered' as const, difficulty: { score: 0.9, probability: 0.9 }, risk: { probability: 0.8 } };

    for (let i = 0; i < 5; i++) watch.sample({ ...issue, number: i + 1 }, laya, 5);
    expect(cloud.calls).toBe(2);

    release();
    await watch.idle();
    watch.sample({ ...issue, number: 9 }, laya, 5);
    await watch.idle();
    expect(cloud.calls).toBe(3);
    expect(sink.save).toHaveBeenCalledTimes(3);
  });
});
