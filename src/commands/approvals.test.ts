/**
 * Tests for ApprovalsCommand: list, show, approve and deny against the shared state directory.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApprovalStore } from '../approvals/store.js';
import { ApprovalsCommand } from './approvals.js';

let dir: string;
let out: string;
let err: string;
let id: string;

function logged(): string {
  return readdirSync(dir)
    .filter((f) => f.startsWith('events.'))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'approvals-cli-'));
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((err += String(s)), true));
  id = new ApprovalStore({ stateDir: dir }).create({
    factory: 'acme/web',
    issue: 12,
    requestedBy: 'worker-3',
    action: { kind: 'command', command: 'npm install left-pad' },
    kind: 'command',
    subject: 'npm install left-pad',
    summary: 'npm install left-pad',
    why: 'adds padding',
  }).id;
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('genesis approvals', () => {
  it('lists pending requests with the command, why and who asked', async () => {
    expect(await new ApprovalsCommand({ stateDir: dir }).execute([])).toBe(0);
    expect(out).toContain(id);
    expect(out).toContain('npm install left-pad');
    expect(out).toContain('adds padding');
    expect(out).toContain('worker-3');
  });

  it('says so when nothing is waiting', async () => {
    new ApprovalStore({ stateDir: dir }).decide(id, { decision: 'deny', decidedBy: 'owner', via: 'cli' });
    await new ApprovalsCommand({ stateDir: dir }).execute(['list']);
    expect(out).toContain('Nothing is waiting');
  });

  it('prints JSON', async () => {
    await new ApprovalsCommand({ stateDir: dir }).execute(['list', '--json']);
    expect(JSON.parse(out)).toHaveLength(1);
  });

  it('approves and logs the decision', async () => {
    expect(await new ApprovalsCommand({ stateDir: dir }).execute(['approve', id])).toBe(0);
    expect(new ApprovalStore({ stateDir: dir }).get(id)).toMatchObject({
      status: 'approved',
      decidedBy: 'owner',
      via: 'cli',
    });
    expect(logged()).toContain('"kind":"approval_decision"');
    expect(logged()).toContain('"decision":"approve"');
  });

  it('denies with a reason', async () => {
    expect(
      await new ApprovalsCommand({ stateDir: dir }).execute(['deny', id, '--reason', 'not now']),
    ).toBe(0);
    expect(new ApprovalStore({ stateDir: dir }).get(id)).toMatchObject({
      status: 'denied',
      note: 'not now',
    });
  });

  it('fails on unknown and already decided requests', async () => {
    const cmd = new ApprovalsCommand({ stateDir: dir });
    expect(await cmd.execute(['approve', 'apr-nope'])).toBe(1);
    expect(err).toContain('no request apr-nope');
    await cmd.execute(['approve', id]);
    expect(await cmd.execute(['deny', id])).toBe(1);
    expect(err).toContain('already approved');
  });

  it('rejects unknown subcommands and missing ids', async () => {
    const cmd = new ApprovalsCommand({ stateDir: dir });
    expect(await cmd.execute(['frobnicate'])).toBe(2);
    expect(await cmd.execute(['approve'])).toBe(2);
  });
});
