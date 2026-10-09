import { describe, expect, it } from 'vitest';
import {
  alertColorVar,
  alertLabel,
  eventFactory,
  eventIcon,
  factoryName,
  formatCountdown,
  feedEvents,
  formatEventText,
  formatPercent,
  formatRelativeTime,
  formatResetAt,
  formatTokens,
  issueRef,
  latestEvents,
} from './format';
import type { WorldEvent } from '@world/types';

// Local-time constructors keep these tests independent of the machine's timezone.
const local = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

describe('issue titles', () => {
  const titles = {
    '165': 'Greybox: factory as a roofless cutaway with its five rooms',
    '7': 'A very long title that goes on and on about many things the issue is about, far too long',
  };

  it('shows the title next to the number, shortened when long, and the number alone when unknown', () => {
    expect(issueRef(165, titles)).toBe('#165 Greybox: factory as a roofless cutaway with its five rooms');
    expect(issueRef(7, titles).length).toBeLessThanOrEqual(64);
    expect(issueRef(7, titles).endsWith('…')).toBe(true);
    expect(issueRef(9, titles)).toBe('#9');
    expect(issueRef(9)).toBe('#9');
  });

  it('uses titles in event text, including worker summaries', () => {
    expect(formatEventText({ kind: 'issue_started', factory: 'f', issue: 165, timestamp: 1 }, titles)).toBe(
      'Started issue #165 Greybox: factory as a roofless cutaway with its five rooms',
    );
    expect(
      formatEventText(
        { kind: 'summary', factory: 'f', agentId: 'worker-1', issue: 165, text: 'Worker round 2 on issue #165 (opus)', timestamp: 1 },
        titles,
      ),
    ).toBe('worker-1: Worker round 2 on issue #165 Greybox: factory as a roofless cutaway with its five rooms (opus)');
  });
});

describe('formatPercent', () => {
  it('rounds and clamps', () => {
    expect(formatPercent(0.62)).toBe('62%');
    expect(formatPercent(0.625)).toBe('63%');
    expect(formatPercent(-1)).toBe('0%');
    expect(formatPercent(1.4)).toBe('100%');
    expect(formatPercent(NaN)).toBe('0%');
  });
});

describe('formatCountdown', () => {
  it('formats each magnitude', () => {
    expect(formatCountdown(45_000)).toBe('45s');
    expect(formatCountdown(12 * 60_000 + 5_000)).toBe('12m 05s');
    expect(formatCountdown((2 * 60 + 15) * 60_000)).toBe('2h 15m');
    expect(formatCountdown((3 * 24 + 4) * 3_600_000)).toBe('3d 4h');
  });
  it('shows "now" at or past zero', () => {
    expect(formatCountdown(0)).toBe('now');
    expect(formatCountdown(-5)).toBe('now');
    expect(formatCountdown(NaN)).toBe('now');
  });
  it('counts straight across midnight', () => {
    expect(formatCountdown(local(2026, 10, 5, 0, 30) - local(2026, 10, 4, 23, 45))).toBe('45m 00s');
  });
  it('counts across the week boundary', () => {
    expect(formatCountdown(local(2026, 10, 8, 9) - local(2026, 10, 1, 9) - 1000)).toBe('6d 23h');
  });
});

describe('formatResetAt', () => {
  it('says today and tomorrow by calendar date', () => {
    const now = local(2026, 10, 4, 23, 50);
    expect(formatResetAt(local(2026, 10, 4, 23, 59), now)).toBe('today 23:59');
    expect(formatResetAt(local(2026, 10, 5, 0, 30), now)).toBe('tomorrow 00:30');
  });
  it('uses the weekday further out, across the week boundary', () => {
    const now = local(2026, 10, 4, 12); // Sunday
    expect(formatResetAt(local(2026, 10, 8, 9), now)).toBe('Thu 09:00');
    expect(formatResetAt(local(2026, 10, 11, 9), now)).toBe('Sun 09:00');
  });
  it('handles month and year rollover', () => {
    expect(formatResetAt(local(2027, 1, 2, 7, 5), local(2026, 12, 31, 22))).toBe('Sat 07:05');
    expect(formatResetAt(local(2027, 1, 1, 7, 5), local(2026, 12, 31, 22))).toBe('tomorrow 07:05');
  });
});

describe('formatTokens', () => {
  it('abbreviates', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(1300)).toBe('1.3k');
    expect(formatTokens(42_000)).toBe('42k');
    expect(formatTokens(1_340_000)).toBe('1.3M');
    expect(formatTokens(-3)).toBe('0');
  });
});

describe('formatRelativeTime', () => {
  const now = 10_000_000;
  it('formats each magnitude', () => {
    expect(formatRelativeTime(now - 2_000, now)).toBe('just now');
    expect(formatRelativeTime(now + 5_000, now)).toBe('just now');
    expect(formatRelativeTime(now - 30_000, now)).toBe('30s ago');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5m ago');
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe('3h ago');
    expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe('2d ago');
  });
});

describe('alert helpers', () => {
  it('maps levels to tokens and labels', () => {
    expect(alertColorVar('amber')).toBe('var(--ge-gauge-amber)');
    expect(alertLabel('green')).toBe('Healthy');
    expect(alertLabel('red')).toBe('Limit reached');
  });
});

describe('events', () => {
  const names = new Map([['owner/busy-repo', 'busy-repo']]);
  const all: WorldEvent[] = [
    { kind: 'issue_started', factory: 'owner/busy-repo', issue: 4, timestamp: 1 },
    { kind: 'issue_finished', factory: 'owner/x', issue: 4, timestamp: 2 },
    {
      kind: 'escalation',
      factory: 'owner/x',
      issue: 4,
      rung: 2,
      reason: 'two rejections',
      timestamp: 3,
    },
    { kind: 'verdict', factory: 'owner/x', issue: 4, role: 'reviewer', pass: false, timestamp: 4 },
    { kind: 'compact', factory: 'owner/x', issue: 4, reason: 'context 80%', timestamp: 5 },
    { kind: 'clear', factory: 'owner/x', issue: 4, timestamp: 6 },
    { kind: 'usage_alert', level: 'amber', message: 'Weekly usage at 30%', timestamp: 7 },
    { kind: 'limit_reached', factory: 'owner/x', timestamp: 8 },
    { kind: 'factory_opened', factory: 'owner/x', timestamp: 9 },
    { kind: 'factory_closed', factory: 'owner/x', reason: 'limit', timestamp: 10 },
    { kind: 'needs_you', factory: 'owner/x', issue: 4, timestamp: 11 },
    { kind: 'proxy_down', message: 'no answer', timestamp: 12 },
  ];

  it('has text and an icon for every kind', () => {
    for (const e of all) {
      expect(formatEventText(e).length).toBeGreaterThan(0);
      expect(eventIcon(e).length).toBeGreaterThan(0);
    }
    expect(formatEventText(all[0]!)).toBe('Started issue #4');
    expect(formatEventText(all[3]!)).toBe('reviewer rejected issue #4');
    expect(formatEventText(all[9]!)).toBe('Factory closed: limit');
    expect(formatEventText(all[11]!)).toBe('Headroom proxy down: no answer');
  });
  it('names the factory, HQ for non-factory events', () => {
    expect(eventFactory(all[0]!, names)).toBe('busy-repo');
    expect(eventFactory(all[1]!, names)).toBe('x');
    expect(eventFactory(all[6]!)).toBe('HQ');
    expect(factoryName('plain')).toBe('plain');
  });
  it('orders newest first and caps without mutating', () => {
    const input = all.slice();
    const out = latestEvents(input, 3);
    expect(out.map((e) => e.timestamp)).toEqual([12, 11, 10]);
    expect(input).toEqual(all);
  });
  it('caps at 200 by default', () => {
    const many: WorldEvent[] = Array.from({ length: 250 }, (_, i) => ({
      kind: 'clear',
      factory: 'a/b',
      issue: i,
      timestamp: i,
    }));
    const out = latestEvents(many);
    expect(out).toHaveLength(200);
    expect(out[0]!.timestamp).toBe(249);
  });
});

describe('feedEvents', () => {
  it('leaves check-bay events and events it cannot word out of the feed', () => {
    const events = [
      { kind: 'issue_started', factory: 'f', issue: 7, timestamp: 1 },
      { kind: 'check_slot', phase: 'started', id: 3, ticket: 7, timestamp: 2 },
      { kind: 'something_new_from_a_newer_server', timestamp: 3 },
    ] as unknown as WorldEvent[];
    expect(feedEvents(events).map((e) => e.kind)).toEqual(['issue_started']);
  });
});
