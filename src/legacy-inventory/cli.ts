/** Inventory CLI: writes the report and fails on references that are not allowlisted. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkAgainstAllowlist, loadAllowlist } from './allowlist.js';
import { renderReport } from './report.js';
import { scanTree } from './scan.js';

/** Runs the inventory and returns the process exit code. */
export function main(argv: string[]): number {
  let root = process.cwd();
  let allowlistPath: string | undefined;
  let reportPath: string | undefined;
  let writeReport = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') root = resolve(argv[++i] ?? '');
    else if (arg === '--allowlist') allowlistPath = resolve(argv[++i] ?? '');
    else if (arg === '--report') reportPath = resolve(argv[++i] ?? '');
    else if (arg === '--no-report') writeReport = false;
    else throw new Error(`unknown argument: ${arg}`);
  }
  const allowlist = loadAllowlist(allowlistPath ?? resolve(root, 'legacy-allowlist.yaml'));
  const refs = scanTree(root);
  if (writeReport) {
    const out = reportPath ?? resolve(root, 'docs/legacy-inventory.md');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, renderReport(refs, allowlist));
  }
  const gate = checkAgainstAllowlist(refs, allowlist);
  for (const ref of gate.unlisted) console.error(`not allowlisted: ${ref.file}:${ref.line}  ${ref.text}`);
  for (const entry of gate.stale) console.error(`stale allowlist entry: ${entry.file}  ${entry.match}`);
  return gate.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
