import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GreyboxCommand } from './greybox.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'greybox-cmd-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function command(at = '2026-10-08T09:00:00.000Z') {
  const out: string[] = [];
  const cmd = new GreyboxCommand({ stateDir: dir, now: () => new Date(at), out: (t) => out.push(t), err: (t) => out.push(t) });
  return { cmd, out };
}

describe('genesis greybox', () => {
  it('status says not signed off until signoff runs, then shows the signer and the timestamp', () => {
    const before = command();
    expect(before.cmd.execute(['status'])).toBe(0);
    expect(before.out.join('')).toContain('not signed off');

    expect(command().cmd.execute(['signoff', '--by', 'owner', '--note', 'blockout reads well'])).toBe(0);

    const after = command();
    expect(after.cmd.execute(['status'])).toBe(0);
    const text = after.out.join('');
    expect(text).toContain('signed off by owner at 2026-10-08T09:00:00.000Z');
    expect(text).toContain('blockout reads well');
  });

  it('signing off again replaces the record', () => {
    command().cmd.execute(['signoff', '--by', 'owner']);
    command('2026-10-09T10:00:00.000Z').cmd.execute(['signoff', '--by', 'lead']);
    const { cmd, out } = command();
    cmd.execute(['status']);
    expect(out.join('')).toContain('signed off by lead at 2026-10-09T10:00:00.000Z');
  });

  it('signoff needs --by', () => {
    const { cmd, out } = command();
    expect(cmd.execute(['signoff'])).toBe(2);
    expect(out.join('')).toContain('--by');
  });
});
