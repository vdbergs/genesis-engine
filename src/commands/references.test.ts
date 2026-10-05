import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import type { GitRunner } from '../git/worktrees.js';
import { ReferencesCommand } from './references.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('data')]);

describe('ReferencesCommand', () => {
  let dir: string;
  let out: string;
  let err: string;
  let calls: string[][];
  let github: FakeGitHub;
  let command: ReferencesCommand;

  const okGit: GitRunner = async (args) => {
    calls.push([...args]);
    return { stdout: '', stderr: '', exitCode: 0 };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ref-cli-'));
    out = '';
    err = '';
    calls = [];
    github = new FakeGitHub();
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err += String(chunk);
      return true;
    });
    command = new ReferencesCommand({ repoRoot: dir, github, gitRunner: okGit });
    writeFileSync(join(dir, 'pic.png'), PNG);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('add opens a PR and files the CEO follow-up issue', async () => {
    expect(await command.execute(['add', join(dir, 'pic.png'), '--note', 'moody'])).toBe(0);

    const verbs = calls.map((c) => c[0]);
    expect(verbs).toEqual(['fetch', 'ls-remote', 'worktree', 'checkout', 'add', 'commit', 'push', 'ls-remote', 'worktree', 'branch']);
    expect(out).toMatch(/PR #\d+/);
    const issues = await github.listOpenIssues();
    expect(issues).toHaveLength(1);
    expect(issues[0].body).toContain('moody');
  });

  it('add --local writes into the references folder without git or GitHub', async () => {
    expect(await command.execute(['add', join(dir, 'pic.png'), '--local', '--note', 'n'])).toBe(0);
    expect(readdirSync(join(dir, 'docs', 'visual', 'references')).sort()).toEqual(['01-pic.md', '01-pic.png']);
    expect(calls).toEqual([]);
    expect(await github.listOpenIssues()).toEqual([]);
  });

  it('add rejects bad arguments with exit code 2', async () => {
    expect(await command.execute(['add'])).toBe(2);
    expect(await command.execute(['add', 'x.png', '--note'])).toBe(2);
    expect(await command.execute(['add', 'x.png', '--note', '--local'])).toBe(2);
    expect(await command.execute(['add', 'x.png', '--bogus'])).toBe(2);
    expect(await command.execute(['add', 'x.png', 'y.png'])).toBe(2);
    expect(calls).toEqual([]);
  });

  it('add reports a bad image as exit code 1', async () => {
    writeFileSync(join(dir, 'bad.png'), 'text');
    expect(await command.execute(['add', join(dir, 'bad.png')])).toBe(1);
    expect(err).toContain('not a valid PNG');
  });

  it('list and status show real status and issue links', async () => {
    const refs = join(dir, 'docs', 'visual', 'references');
    mkdirSync(refs, { recursive: true });
    writeFileSync(join(refs, '01-a.png'), PNG);
    writeFileSync(join(refs, '01-a.md'), '# A\n\n**Status:** applied\n**Issues:** #5, #6\n');
    writeFileSync(join(refs, '02-b.png'), PNG);
    writeFileSync(join(refs, '02-b.md'), '# B\n\n<!-- brief-stub -->\n');

    expect(await command.execute(['list'])).toBe(0);
    expect(out).toContain('01: a [applied]');
    expect(out).toContain('Issues: #5, #6');
    expect(out).toContain('02: b [new]');

    out = '';
    expect(await command.execute(['status', '1'])).toBe(0);
    expect(out).toContain('Status: applied');
    expect(out).toContain('#5, #6');
  });

  it('status rejects a non-number and an unknown reference', async () => {
    expect(await command.execute(['status', 'abc'])).toBe(2);
    expect(await command.execute(['status'])).toBe(2);
    expect(await command.execute(['status', '9'])).toBe(1);
  });

  it('unknown or missing subcommands exit 2', async () => {
    expect(await command.execute([])).toBe(2);
    expect(await command.execute(['wat'])).toBe(2);
  });
});
