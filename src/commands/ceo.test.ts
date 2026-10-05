import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProposalStore } from '../ceo/index.js';
import { FakeGitHub } from '../github/fake.js';
import { CeoCommand } from './ceo.js';

describe('genesis ceo', () => {
  let dir: string;
  let out: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-cli-'));
    out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const proposal = { title: 'Add status page', why: 'Owners need status.', build: ['a', 'b'], acceptance: ['t'], ownerChecks: [], dependsOn: [], labels: [] };

  it('list prints pending proposals with id, title, why and build count', async () => {
    const [stored] = new ProposalStore({ stateDir: dir }).add([proposal]);
    expect(await new CeoCommand({ stateDir: dir }).execute(['list'])).toBe(0);
    expect(out).toContain(stored.id);
    expect(out).toContain('Add status page');
    expect(out).toContain('why: Owners need status.');
    expect(out).toContain('build: 2 item(s)');
  });

  it('approve files the issue and reject marks it rejected', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const [a, b] = store.add([proposal, { ...proposal, title: 'Other' }]);
    const github = new FakeGitHub();
    const cli = new CeoCommand({ stateDir: dir, github });
    expect(await cli.execute(['approve', a.id])).toBe(0);
    expect(await cli.execute(['reject', b.id, '--reason', 'no'])).toBe(0);
    expect(store.get(a.id)).toMatchObject({ status: 'filed' });
    expect(store.get(b.id)).toMatchObject({ status: 'rejected', rejectReason: 'no' });
  });
});
