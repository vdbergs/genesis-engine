import { describe, expect, it } from 'vitest';
import type { Event } from '../events/types.js';
import { createPlanVerdictRecorder } from './planVerdictRecorder.js';

const setup = () => {
  const events: Event[] = [];
  return { events, recorder: createPlanVerdictRecorder({ record: (e) => events.push(e) }, 'f') };
};

describe('createPlanVerdictRecorder', () => {
  it('stores an approve with the ticket and the revision, and no reason', () => {
    const { events, recorder } = setup();
    recorder.record({ issue: 7, revision: 2, session: 's1', verdict: 'approve' });
    expect(events).toEqual([expect.objectContaining({ kind: 'plan_verdict', issue: 7, revision: 2, session: 's1', verdict: 'approve' })]);
    expect(events[0]).not.toHaveProperty('reason');
  });

  it('stores a reject with its reason code', () => {
    const { events, recorder } = setup();
    recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'reject', reason: 'missing_acceptance' });
    expect(events).toEqual([expect.objectContaining({ kind: 'plan_verdict', verdict: 'reject', reason: 'missing_acceptance' })]);
  });

  it('refuses a reject without a reason code, or with an unknown one, and writes nothing', () => {
    const { events, recorder } = setup();
    expect(() => recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'reject' })).toThrow(/reason code/);
    expect(() => recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'reject', reason: 'vibes' })).toThrow(/reason code/);
    expect(events).toEqual([]);
  });

  it('stores the untested-acceptance reason with the verdict', () => {
    const { events, recorder } = setup();
    recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'reject', reason: 'untested-acceptance' });
    expect(events).toEqual([expect.objectContaining({ kind: 'plan_verdict', verdict: 'reject', reason: 'untested-acceptance' })]);
  });

  it('writes one event per session', () => {
    const { events, recorder } = setup();
    recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'reject', reason: 'too_big' });
    recorder.record({ issue: 7, revision: 1, session: 's1', verdict: 'approve' });
    recorder.record({ issue: 7, revision: 2, session: 's2', verdict: 'approve' });
    expect(events.map((e) => e.kind === 'plan_verdict' && [e.session, e.verdict])).toEqual([
      ['s1', 'reject'],
      ['s2', 'approve'],
    ]);
  });
});
