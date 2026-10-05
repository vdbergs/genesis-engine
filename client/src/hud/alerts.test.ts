import { describe, expect, it } from 'vitest';
import type { WorldEvent } from '@world/types';
import { AlertTracker, freshAlert, type UsageAlert } from './alerts';

const T = 1_000_000;
const alert = (timestamp: number, message = 'Weekly usage passed 30%'): UsageAlert => ({
  kind: 'usage_alert',
  level: 'amber',
  message,
  timestamp,
});
const verdict = (timestamp: number): WorldEvent => ({
  kind: 'verdict',
  factory: 'a/b',
  issue: 1,
  role: 'reviewer',
  pass: true,
  timestamp,
});

describe('freshAlert', () => {
  it('ignores alerts that came with the snapshot', () => {
    expect(freshAlert({ generatedAt: T, events: [alert(T - 60_000)] }, -Infinity)).toBeNull();
  });

  it('finds the newest live alert even when it is not at the head of the feed', () => {
    const live = alert(T + 1000);
    const events = [verdict(T + 2000), live, alert(T - 1)];
    expect(freshAlert({ generatedAt: T, events }, -Infinity)).toBe(live);
    expect(freshAlert({ generatedAt: T, events }, live.timestamp)).toBeNull();
  });
});

describe('AlertTracker', () => {
  it('shows each live alert once, however often the feed changes', () => {
    const tracker = new AlertTracker();
    const live = alert(T + 1000);
    expect(tracker.next({ generatedAt: T, events: [live] })).toBe(live);
    expect(tracker.next({ generatedAt: T, events: [verdict(T + 2000), live] })).toBeNull();
    // The feed reset to the snapshot: the old alert is history.
    expect(tracker.next({ generatedAt: T, events: [alert(T - 1)] })).toBeNull();
  });

  it('remembers a dismissal when the same alert comes round again', () => {
    const tracker = new AlertTracker();
    const first = alert(T + 1000);
    tracker.next({ generatedAt: T, events: [first] });
    tracker.dismiss(first);
    expect(tracker.next({ generatedAt: T, events: [alert(T + 21_000)] })).toBeNull();
    const other = alert(T + 41_000, 'Weekly usage passed 40%');
    expect(tracker.next({ generatedAt: T, events: [other] })).toBe(other);
  });

  it('shows a repeat of an alert that was never dismissed', () => {
    const tracker = new AlertTracker();
    tracker.next({ generatedAt: T, events: [alert(T + 1000)] });
    const again = alert(T + 21_000);
    expect(tracker.next({ generatedAt: T, events: [again] })).toBe(again);
  });
});
