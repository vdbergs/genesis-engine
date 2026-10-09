/** Tests for the Laya decision log: the model goes to the event log and the ticket comment in every mode. */

import { describe, expect, it, vi } from 'vitest';
import type { Event } from '../events/types.js';
import type { GitHubClient } from '../github/types.js';
import { recordLayaDecision } from './laya-log.js';

function target() {
  const comment = vi.fn(async () => {});
  const events: Event[] = [];
  return {
    comment,
    events,
    target: { github: { comment } as unknown as GitHubClient, issue: 5, factory: 'f1', eventLog: { record: (e: Event) => events.push(e) } },
  };
}

describe('recordLayaDecision', () => {
  it('writes the model on a shadow decision', async () => {
    const t = target();
    await recordLayaDecision({ role: 'routing', fallback: false, detail: 'worker/silver', model: 'qwen' }, t.target);
    expect(t.events[0]).toMatchObject({ kind: 'laya_decision', role: 'routing', model: 'qwen' });
    expect(t.comment).toHaveBeenCalledWith(5, 'Laya routing: worker/silver (fallback: no, model qwen)');
  });

  it('writes the model and spot-check on a live decision', async () => {
    const t = target();
    await recordLayaDecision(
      { role: 'pass_fail', fallback: false, detail: 'pass: ok', model: 'gemma', spotChecked: true, mode: 'live' },
      t.target,
    );
    expect(t.events[0]).toMatchObject({ role: 'pass_fail', model: 'gemma', spotChecked: true, mode: 'live' });
    expect(t.comment).toHaveBeenCalledWith(5, 'Laya pass_fail: pass: ok (fallback: no, model gemma, spot-checked: yes)');
  });

  it('writes the fallback reason on the event', async () => {
    const t = target();
    await recordLayaDecision({ role: 'routing', fallback: true, detail: 'unavailable', fallbackReason: 'invalid_output' }, t.target);
    expect(t.events[0]).toMatchObject({ kind: 'laya_decision', fallback: true, fallbackReason: 'invalid_output' });
  });
});
