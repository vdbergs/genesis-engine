import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalBoard } from '../board/index.js';
import { loadConfig } from '../config/load.js';
import { createRunSchedule } from '../run/scheduler.js';
import { MAX_REPORT_AGE_MS } from '../switchover/index.js';
import { SwitchoverCommand } from './switchover.js';

const NOW = Date.parse('2026-10-08T12:00:00Z');
const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(options: { board?: LocalBoard } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-switchover-'));
  dirs.push(dir);
  const stateDir = path.join(dir, '.state');
  mkdirSync(stateDir);
  const configPath = path.join(dir, 'genesis.config.yaml');
  const original = readFileSync(path.join(repoRoot, 'genesis.config.yaml'), 'utf8');
  writeFileSync(configPath, original);
  const reportPath = path.join(stateDir, 'parity-report.json');
  const manifestPath = path.join(dir, 'parity-manifest.yaml');
  writeFileSync(manifestPath, '- duty: Lights\n  replacement: src/run/loop.ts\n  status: covered\n');
  const manifestSha256 = createHash('sha256').update(readFileSync(manifestPath)).digest('hex');
  const backupPath = path.join(stateDir, 'cubefarm-backup.json');
  const board = options.board ?? new LocalBoard({ dbPath: ':memory:', repoRoot: dir });
  const out: string[] = [];
  const err: string[] = [];
  const run = (...args: string[]) =>
    new SwitchoverCommand({ board, configPath, reportPath, manifestPath, backupPath, now: () => NOW, out: (t) => out.push(t), err: (t) => err.push(t) }).execute(args);
  const report = (patch: Record<string, unknown> = {}, ageMs = 0) =>
    writeFileSync(reportPath, JSON.stringify({ generatedAt: new Date(NOW - ageMs).toISOString(), ok: true, manifestSha256, gaps: [], ...patch }));
  const config = () => readFileSync(configPath, 'utf8');
  return { dir, stateDir, configPath, backupPath, board, original, out, err, run, report, config };
}

describe('genesis switchover retire-cubefarm: the gate', () => {
  it('refuses, naming the script that makes a report, when there is none', async () => {
    const s = setup();
    expect(await s.run('retire-cubefarm')).toBe(1);
    const script = /npm run ([\w:-]+)/.exec(s.err.join(''))![1];
    const scripts = (JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts[script]).toBeDefined();
  });

  const cases: Array<[string, (s: ReturnType<typeof setup>) => void, RegExp]> = [
    ['is red', (s) => s.report({ ok: false, gaps: [{ duty: 'x' }] }), /red/],
    ['is not JSON', (s) => writeFileSync(path.join(s.stateDir, 'parity-report.json'), '{nope'), /not valid JSON/],
    ['has a malformed generatedAt', (s) => s.report({ generatedAt: 'yesterday-ish' }), /generatedAt/],
    ['is dated in the future', (s) => s.report({}, -60_000), /future/],
    ['was made from a different manifest', (s) => s.report({ manifestSha256: 'f'.repeat(64) }), /not made from/],
    ['is 7 days and 1 ms old', (s) => s.report({}, MAX_REPORT_AGE_MS + 1), /7 days old/],
  ];
  it.each(cases)('refuses when the report %s, changing nothing', async (_name, arrange, message) => {
    const s = setup();
    arrange(s);
    expect(await s.run('retire-cubefarm')).toBe(1);
    expect(s.err.join('')).toMatch(message);
    expect(s.config()).toBe(s.original);
    expect(existsSync(s.backupPath)).toBe(false);
    expect(s.board.list()).toHaveLength(0);
  });

  it('accepts a green report that is 6 days 23 hours old', async () => {
    const s = setup();
    s.report({}, MAX_REPORT_AGE_MS - 60 * 60 * 1000);
    expect(await s.run('retire-cubefarm')).toBe(0);
  });
});

describe('genesis switchover retire-cubefarm', () => {
  it('turns the cubefarm trigger off and leaves the run loop schedule alone', async () => {
    const s = setup();
    s.report();
    const before = loadConfig(s.configPath);
    expect(await s.run('retire-cubefarm')).toBe(0);
    const after = loadConfig(s.configPath);

    // Only the trigger line differs.
    expect(s.config()).toBe(s.original.replace(/^(\s+trigger:\s*)cubefarm/m, '$1internal'));
    expect(after.scheduler?.interval_minutes).toBe(before.scheduler?.interval_minutes);
    expect(after.scheduler?.trigger).toBe('internal');

    const build = (trigger: 'cubefarm' | 'internal', config: typeof before) => {
      const spawn = vi.fn(() => ({ once: vi.fn(), unref: vi.fn() }));
      const options = {
        factoryId: 'f',
        trigger,
        intervalMs: (config.scheduler?.interval_minutes ?? 5) * 60_000,
        stateDir: s.stateDir,
        command: ['genesis'] as [string],
        spawn: spawn as never,
        log: () => {},
        now: () => NOW,
      };
      return { spawn, options, schedule: createRunSchedule(options) };
    };
    const old = build(before.scheduler!.trigger, before);
    const next = build(after.scheduler!.trigger, after);
    const { trigger: oldTrigger, ...oldRest } = old.options;
    const { trigger: newTrigger, ...newRest } = next.options;
    const same = ({ factoryId, intervalMs, stateDir, command }: typeof oldRest) => ({ factoryId, intervalMs, stateDir, command });
    expect(same(oldRest)).toEqual(same(newRest));
    expect([oldTrigger, newTrigger]).toEqual(['cubefarm', 'internal']);
    await old.schedule.tick();
    await next.schedule.tick();
    expect(old.spawn).not.toHaveBeenCalled();
    expect(next.spawn).toHaveBeenCalledTimes(1);
  });

  it('records the retirement on the board', async () => {
    const s = setup();
    s.report();
    await s.run('retire-cubefarm');
    const [ticket] = s.board.list();
    expect(ticket).toMatchObject({ title: 'Retire cubefarm', state: 'closed', source: 'switchover' });
  });

  it('--dry-run lists the change and touches no file and no board state', async () => {
    const s = setup();
    s.report();
    const listing = () => readdirSync(s.stateDir).sort();
    const before = listing();
    expect(await s.run('retire-cubefarm', '--dry-run')).toBe(0);
    expect(s.out.join('')).toContain('scheduler.trigger: cubefarm -> internal');
    expect(s.config()).toBe(s.original);
    expect(listing()).toEqual(before);
    expect(s.board.list()).toHaveLength(0);
  });

  it('says so, and changes nothing, when scheduler.trigger is not set (cubefarm is the default)', async () => {
    const s = setup();
    s.report();
    const unset = s.original.replace(/^ +trigger:.*\r?\n/m, '');
    writeFileSync(s.configPath, unset);
    expect(await s.run('retire-cubefarm')).toBe(1);
    expect(s.err.join('')).toContain('defaults to cubefarm');
    expect(s.config()).toBe(unset);
    expect(existsSync(s.backupPath)).toBe(false);
  });

  it('never opens the board for --dry-run', async () => {
    const s = setup();
    s.report();
    const open = vi.fn(() => s.board);
    const command = new SwitchoverCommand({
      board: open, configPath: s.configPath, reportPath: path.join(s.stateDir, 'parity-report.json'),
      manifestPath: path.join(s.dir, 'parity-manifest.yaml'), backupPath: s.backupPath, now: () => NOW, out: () => {}, err: () => {},
    });
    expect(await command.execute(['retire-cubefarm', '--dry-run'])).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it('notes the rollback on the ticket when the second backup write fails', async () => {
    const s = setup();
    s.report();
    const addComment = vi.spyOn(s.board, 'addComment');
    const real = s.board.addTicket.bind(s.board);
    vi.spyOn(s.board, 'addTicket').mockImplementation((o) => {
      const ticket = real(o);
      rmSync(s.backupPath);
      mkdirSync(s.backupPath); // the next write to the backup path now fails
      return ticket;
    });
    expect(await s.run('retire-cubefarm')).toBe(1);
    expect(s.config()).toBe(s.original);
    expect(addComment).toHaveBeenCalledWith(expect.any(Number), 'genesis', expect.stringContaining('rolled back'));
  });

  it('rolls the config back and keeps no backup when the board write fails', async () => {
    const s = setup();
    s.report();
    vi.spyOn(s.board, 'addTicket').mockImplementation(() => {
      throw new Error('board is locked');
    });
    expect(await s.run('retire-cubefarm')).toBe(1);
    expect(s.err.join('')).toContain('board is locked');
    expect(s.config()).toBe(s.original);
    expect(existsSync(s.backupPath)).toBe(false);
  });
});

describe('genesis switchover restore', () => {
  it('brings the config back byte for byte', async () => {
    const s = setup();
    s.report();
    await s.run('retire-cubefarm');
    expect(s.config()).not.toBe(s.original);
    expect(await s.run('restore')).toBe(0);
    expect(s.config()).toBe(s.original);
    expect(existsSync(s.backupPath)).toBe(false);
    expect(s.board.comments(s.board.list()[0].number)).toHaveLength(1);
  });

  it('keeps the original when retire runs twice (the second is a no-op)', async () => {
    const s = setup();
    s.report();
    await s.run('retire-cubefarm');
    expect(await s.run('retire-cubefarm')).toBe(0);
    expect(s.out.join('')).toContain('already retired');
    expect(s.board.list()).toHaveLength(1);
    await s.run('restore');
    expect(s.config()).toBe(s.original);
  });

  it('refuses to overwrite later edits unless --force', async () => {
    const s = setup();
    s.report();
    await s.run('retire-cubefarm');
    const edited = `${s.config()}\n# later edit\n`;
    writeFileSync(s.configPath, edited);
    expect(await s.run('restore')).toBe(1);
    expect(s.config()).toBe(edited);
    expect(await s.run('restore', '--force')).toBe(0);
    expect(s.config()).toBe(s.original);
  });

  it('says so when there is nothing to restore', async () => {
    const s = setup();
    expect(await s.run('restore')).toBe(1);
    expect(s.err.join('')).toContain('nothing to restore');
  });
});
