/**
 * Tests for the approval.approve / approval.deny world commands the HUD calls.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Approvals } from '../approvals/service.js';
import { ApprovalPolicy } from '../approvals/policy.js';
import { DEFAULT_APPROVALS } from '../approvals/defaults.js';
import { ApprovalStore } from '../approvals/store.js';
import { FakeEventLog } from '../events/fake.js';
import { handleCommand, type CommandDependencies } from './commands.js';

let dir: string;
let events: FakeEventLog;
let approvals: Approvals;
let id: string;

function deps(withApprovals: boolean): CommandDependencies {
  return {
    eventLog: events,
    approvals: withApprovals ? approvals : undefined,
  } as unknown as CommandDependencies;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'approval-cmds-'));
  events = new FakeEventLog();
  const store = new ApprovalStore({ stateDir: dir });
  approvals = new Approvals({ policy: new ApprovalPolicy(DEFAULT_APPROVALS), store, events });
  id = store.create({
    factory: 'acme/web',
    requestedBy: 'worker-1',
    action: { kind: 'usage', op: 'raise-limit' },
    kind: 'usage',
    subject: 'raise-limit',
    summary: 'raise the usage limit',
    why: 'weekly meter at 49%',
  }).id;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('approval commands', () => {
  it('approve decides the request and logs it once', async () => {
    const result = await handleCommand({ type: 'approval.approve', requestId: id }, deps(true));
    expect(result.ok).toBe(true);
    expect(approvals.get(id)?.status).toBe('approved');
    expect(approvals.get(id)?.via).toBe('client');
    expect(events.getEvents()).toHaveLength(1);
  });

  it('deny passes the note back', async () => {
    await handleCommand({ type: 'approval.deny', requestId: id, note: 'wait for Monday' }, deps(true));
    expect(approvals.get(id)).toMatchObject({ status: 'denied', note: 'wait for Monday' });
  });

  it('reports unknown and already decided requests', async () => {
    expect(await handleCommand({ type: 'approval.approve', requestId: 'apr-x' }, deps(true))).toEqual({
      ok: false,
      error: { command: 'approval.approve', reason: 'request_unknown' },
    });
    await handleCommand({ type: 'approval.approve', requestId: id }, deps(true));
    expect(await handleCommand({ type: 'approval.deny', requestId: id }, deps(true))).toEqual({
      ok: false,
      error: { command: 'approval.deny', reason: 'already_decided' },
    });
  });

  it('fails clearly when approvals are not wired up', async () => {
    expect(await handleCommand({ type: 'approval.approve', requestId: id }, deps(false))).toEqual({
      ok: false,
      error: { command: 'approval.approve', reason: 'approvals_unavailable' },
    });
  });
});
