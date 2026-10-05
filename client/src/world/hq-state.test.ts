import { describe, expect, it } from 'vitest';
import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import { balerRunning, ceoState, gaugeState } from './hq-state';

const usage = busySnapshot.hq.usage;
const needsYou = [{ nameplate: 'needs-you' as const }];
const normal = [{ nameplate: 'normal' as const }];

describe('ceoState', () => {
  it('is idle when nothing wants the CEO', () => {
    expect(ceoState(usage, normal, false)).toBe('idle');
    expect(ceoState(null, [], false)).toBe('idle');
  });
  it('rings on an alert', () => {
    expect(ceoState(usage, normal, true)).toBe('ringing');
  });
  it('stands with the phone out while awaiting the CEO, over ringing and texting', () => {
    const waiting = limitReachedSnapshot.hq.usage;
    expect(ceoState(waiting, normal, false)).toBe('phone-out');
    expect(ceoState(waiting, needsYou, true)).toBe('phone-out');
  });
  it('texts when a factory needs them', () => {
    expect(ceoState(usage, needsYou, false)).toBe('texting');
    expect(ceoState(usage, needsYou, true)).toBe('ringing');
  });
});

describe('gaugeState', () => {
  it('maps the three alert levels and defaults to green', () => {
    expect(gaugeState(quietSnapshot.hq.usage)).toBe('green');
    expect(gaugeState(busySnapshot.hq.usage)).toBe('amber');
    expect(gaugeState(limitReachedSnapshot.hq.usage)).toBe('red');
    expect(gaugeState(null)).toBe('green');
  });
});

describe('balerRunning', () => {
  it('runs only when the proxy is healthy and saving tokens', () => {
    expect(balerRunning(true, { ...usage, headroomTokensSavedToday: 1000 })).toBe(true);
    expect(balerRunning(false, { ...usage, headroomTokensSavedToday: 1000 })).toBe(false);
    expect(balerRunning(true, { ...usage, headroomTokensSavedToday: 0 })).toBe(false);
    expect(balerRunning(true, null)).toBe(false);
  });
});
