/**
 * Tests for the approvals service: asks pause only their own task, decisions
 * are logged, denials come back as feedback, and secrets never reach the log.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeEventLog } from '../events/fake.js';
import { DEFAULT_APPROVALS } from './defaults.js';
import { ApprovalPolicy } from './policy.js';
import { Approvals, redactSecrets } from './service.js';
import { ApprovalStore } from './store.js';
import type { ApprovalAction, ApprovalRequest } from './types.js';

let dir: string;
let events: FakeEventLog;
let seen: ApprovalRequest[];
let approvals: Approvals;

const install: ApprovalAction = { kind: 'command', command: 'npm install left-pad' };

function ctx(factory: string, requestedBy = 'worker-1') {
  return { factory, issue: 7, requestedBy, why: 'needed for the feature' };
}

/** Resolves true if the promise settles within a few poll intervals. */
async function settles(p: Promise<unknown>, ms = 60): Promise<boolean> {
  return Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'approvals-'));
  events = new FakeEventLog();
  seen = [];
  approvals = new Approvals({
    policy: new ApprovalPolicy(DEFAULT_APPROVALS, ['test', 'lint', 'typecheck', 'build']),
    store: new ApprovalStore({ stateDir: dir }),
    events,
    onRequested: (r) => {
      seen.push(r);
    },
    pollMs: 5,
    now: () => 1_000,
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Approvals.request', () => {
  it('lets an allowed action through without a prompt or an event', async () => {
    const outcome = await approvals.request({ kind: 'command', command: 'npm test' }, ctx('a/a'));
    expect(outcome).toEqual({ allowed: true, level: 'allow' });
    expect(approvals.list()).toEqual([]);
    expect(events.getEvents()).toEqual([]);
  });

  it('refuses a denied action at once and logs the policy decision', async () => {
    const outcome = await approvals.request(
      { kind: 'git', op: 'push-force', ref: 'swarm/x' },
      ctx('a/a'),
    );
    expect(outcome.allowed).toBe(false);
    expect(outcome.level).toBe('deny');
    expect(approvals.list()).toEqual([]);
    expect(events.getEvents()).toMatchObject([
      {
        kind: 'approval_decision',
        factory: 'a/a',
        requestedBy: 'worker-1',
        decision: 'deny',
        decidedBy: 'policy',
        via: 'policy',
      },
    ]);
  });

  it('pauses on ask, then resumes when the owner approves', async () => {
    const pending = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 20));
    expect(await settles(pending, 20)).toBe(false);

    const [request] = approvals.list({ status: 'pending' });
    expect(request).toMatchObject({
      factory: 'a/a',
      issue: 7,
      requestedBy: 'worker-1',
      summary: 'npm install left-pad',
      why: 'needed for the feature',
    });
    expect(seen).toHaveLength(1);

    expect(approvals.decide(request!.id, 'approve', 'client').ok).toBe(true);
    expect(await pending).toEqual({ allowed: true, level: 'ask', requestId: request!.id });
  });

  it('hands a denial back as feedback with the owner note', async () => {
    const pending = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));
    const [request] = approvals.list({ status: 'pending' });
    approvals.decide(request!.id, 'deny', 'cli', 'use the existing helper instead');

    const outcome = await pending;
    expect(outcome.allowed).toBe(false);
    if (!outcome.allowed) {
      expect(outcome.feedback).toContain('npm install left-pad');
      expect(outcome.feedback).toContain('use the existing helper instead');
    }
  });

  it('an ask in one factory never blocks another factory', async () => {
    const blocked = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));

    // Factory b keeps working: allow, deny and its own ask all resolve independently.
    const allowed = await approvals.request({ kind: 'command', command: 'npm test' }, ctx('b/b'));
    expect(allowed.allowed).toBe(true);

    const otherAsk = approvals.request(
      { kind: 'command', command: 'npm install other' },
      ctx('b/b', 'worker-2'),
    );
    await new Promise((r) => setTimeout(r, 10));
    const [first, second] = approvals.list({ status: 'pending' });
    approvals.decide(second!.id, 'approve', 'client');
    expect(await otherAsk).toMatchObject({ allowed: true, level: 'ask' });

    // Factory a is still waiting, untouched.
    expect(await settles(blocked, 20)).toBe(false);
    expect(approvals.get(first!.id)?.status).toBe('pending');
    approvals.decide(first!.id, 'approve', 'client');
    expect(await blocked).toMatchObject({ allowed: true });
  });

  it('notices a decision made in another process', async () => {
    const pending = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));
    const [request] = approvals.list({ status: 'pending' });

    // The CLI is its own process: it writes the store directly.
    new ApprovalStore({ stateDir: dir }).decide(request!.id, {
      decision: 'approve',
      decidedBy: 'owner',
      via: 'cli',
    });
    expect(await pending).toMatchObject({ allowed: true, level: 'ask' });
  });

  it('stops waiting when aborted and leaves the request pending', async () => {
    const controller = new AbortController();
    const pending = approvals.request(install, ctx('a/a'), { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
    expect(approvals.list({ status: 'pending' })).toHaveLength(1);
  });

  it('still asks when the notifier throws', async () => {
    const failing = new Approvals({
      policy: new ApprovalPolicy(DEFAULT_APPROVALS),
      store: new ApprovalStore({ stateDir: dir }),
      events,
      onRequested: () => {
        throw new Error('phone is off');
      },
      pollMs: 5,
    });
    const pending = failing.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));
    expect(failing.list({ status: 'pending' })).toHaveLength(1);
    failing.decide(failing.list()[0]!.id, 'approve', 'notifier');
    expect(await pending).toMatchObject({ allowed: true });
  });
});

describe('decision log', () => {
  it('records who, what, approve or deny, and when', async () => {
    const pending = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));
    const [request] = approvals.list();
    approvals.decide(request!.id, 'approve', 'client');
    await pending;

    expect(events.getEvents()).toEqual([
      {
        kind: 'approval_requested',
        factory: 'a/a',
        issue: 7,
        requestId: request!.id,
        requestedBy: 'worker-1',
        action: 'npm install left-pad',
        why: 'needed for the feature',
        timestamp: 1_000,
      },
      {
        kind: 'approval_decision',
        factory: 'a/a',
        issue: 7,
        requestId: request!.id,
        requestedBy: 'worker-1',
        action: 'npm install left-pad',
        decision: 'approve',
        decidedBy: 'owner',
        via: 'client',
        note: undefined,
        timestamp: 1_000,
      },
    ]);
  });

  it('refuses a second decision on the same request', async () => {
    const pending = approvals.request(install, ctx('a/a'));
    await new Promise((r) => setTimeout(r, 10));
    const [request] = approvals.list();
    expect(approvals.decide(request!.id, 'deny', 'client').ok).toBe(true);
    const again = approvals.decide(request!.id, 'approve', 'cli');
    expect(again).toMatchObject({ ok: false, reason: 'already_decided' });
    expect(approvals.decide('apr-nope', 'approve', 'cli')).toMatchObject({
      ok: false,
      reason: 'not_found',
    });
    await pending;
    expect(events.getEvents().filter((e) => e.kind === 'approval_decision')).toHaveLength(1);
  });

  it('keeps secrets out of the request and the log', async () => {
    const pending = approvals.request(
      { kind: 'command', command: 'curl -H "Authorization: Bearer abcdef0123456789abcdef" https://x.example' },
      ctx('a/a'),
    );
    await new Promise((r) => setTimeout(r, 10));
    const [request] = approvals.list();
    approvals.decide(request!.id, 'deny', 'client');
    await pending;
    expect(request!.summary).not.toContain('abcdef0123456789');
    expect(JSON.stringify(events.getEvents())).not.toContain('abcdef0123456789');
  });
});

describe('redactSecrets', () => {
  it.each([
    ['token ghp_abcdefghijklmnopqrstuvwx', 'token [redacted]'],
    ['API_KEY=hunter2 npm run build', 'API_KEY=[redacted] npm run build'],
    ['npm install left-pad', 'npm install left-pad'],
  ])('%s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });
});
