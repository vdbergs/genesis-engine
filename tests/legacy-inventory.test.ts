/**
 * Issue #209: inventory of remaining seed-factory dependencies, and the gate that stops new ones.
 * The search term is built by concatenation so this file does not trip its own scan.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/legacy-inventory/cli.js';
import {
  checkAgainstAllowlist,
  loadAllowlist,
  parseAllowlist,
  renderReport,
  scanTree,
} from '../src/legacy-inventory/index.js';

const TERM = 'cube' + 'farm';
const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'legacy-inventory');
const TREE = join(FIXTURES, 'tree');
const CLEAN_TREE = join(FIXTURES, 'clean-tree');
const LIVE_ALLOWLIST = join(process.cwd(), 'legacy-allowlist.yaml');

const where = (refs: { file: string; line: number }[]) => refs.map((r) => `${r.file}:${r.line}`);

afterEach(() => vi.restoreAllMocks());

describe('scanTree', () => {
  it('reports exactly the known file:line entries of the fixture tree, one of each kind', () => {
    const refs = scanTree(TREE);
    expect(where(refs)).toEqual(['app.txt:2', 'env.sample:1', 'run.sh:2', 'settings.yaml:2']);
    expect(refs.map((r) => r.kind)).toEqual(['import', 'env', 'cli', 'config']);
  });

  it('skips node_modules and dist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-scan-'));
    try {
      cpSync(TREE, dir, { recursive: true });
      for (const skipped of ['node_modules/pkg', 'dist']) {
        mkdirSync(join(dir, skipped), { recursive: true });
        writeFileSync(join(dir, skipped, 'x.txt'), `uses ${TERM}\n`);
      }
      expect(where(scanTree(dir))).toEqual(where(scanTree(TREE)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('gate', () => {
  it('fails on a reference that is not on the allowlist', () => {
    const allowlist = loadAllowlist(join(FIXTURES, 'partial-allowlist.yaml'));
    const gate = checkAgainstAllowlist(scanTree(TREE), allowlist);
    expect(gate.ok).toBe(false);
    expect(where(gate.unlisted)).toEqual(['env.sample:1']);
    expect(gate.stale).toEqual([]);
  });

  it('passes when every reference is on the allowlist', () => {
    const allowlist = loadAllowlist(join(FIXTURES, 'clean-allowlist.yaml'));
    const gate = checkAgainstAllowlist(scanTree(CLEAN_TREE), allowlist);
    expect(gate).toEqual({ ok: true, unlisted: [], stale: [] });
  });

  it('fails on a stale allowlist entry', () => {
    const allowlist = parseAllowlist(
      readFileSync(join(FIXTURES, 'clean-allowlist.yaml'), 'utf8') +
        '- file: gone.txt\n  match: nothing\n  reason: removed long ago\n',
    );
    const gate = checkAgainstAllowlist(scanTree(CLEAN_TREE), allowlist);
    expect(gate.ok).toBe(false);
    expect(gate.unlisted).toEqual([]);
    expect(gate.stale.map((e) => e.file)).toEqual(['gone.txt']);
  });

  it('CLI exits 1 for an unlisted reference and 0 when all are listed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const run = (root: string, allowlist: string) =>
      main(['--root', root, '--allowlist', join(FIXTURES, allowlist), '--no-report']);
    expect(run(TREE, 'partial-allowlist.yaml')).toBe(1);
    expect(run(CLEAN_TREE, 'clean-allowlist.yaml')).toBe(0);
  });
});

describe('allowlist validation', () => {
  it('rejects an entry without a reason', () => {
    expect(() => parseAllowlist('- file: a.txt\n  match: x\n')).toThrow(/reason/);
  });

  it('rejects a duplicate entry', () => {
    const entry = '- file: a.txt\n  match: x\n  reason: r\n';
    expect(() => parseAllowlist(entry + entry)).toThrow(/duplicate/);
  });
});

describe('live repo', () => {
  const root = process.cwd();
  const allowlist = loadAllowlist(LIVE_ALLOWLIST);

  it('has no references outside the allowlist, and no stale entries', () => {
    const gate = checkAgainstAllowlist(scanTree(root), allowlist);
    expect({ unlisted: where(gate.unlisted), stale: gate.stale.map((e) => `${e.file}: ${e.match}`) }).toEqual({
      unlisted: [],
      stale: [],
    });
  });

  it('does not scan fixtures, the allowlist or the report', () => {
    const files = new Set(scanTree(root).map((r) => r.file));
    for (const file of files) {
      expect(file.startsWith('tests/fixtures/legacy-inventory/')).toBe(false);
    }
    expect(files.has('legacy-allowlist.yaml')).toBe(false);
    expect(files.has('docs/legacy-inventory.md')).toBe(false);
  });

  it('renders the same report every time, and the committed report is current', () => {
    const first = renderReport(scanTree(root), allowlist);
    expect(renderReport(scanTree(root), allowlist)).toBe(first);
    expect(readFileSync(join(root, 'docs', 'legacy-inventory.md'), 'utf8').replace(/\r\n/g, '\n')).toBe(first);
  });
});
