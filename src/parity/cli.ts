/** Parity CLI: prints whether every seed-factory duty has a Genesis Engine replacement. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkParity, loadManifest } from './manifest.js';
import { parityReportJson, renderParityReport } from './report.js';

/** Prints the parity report, saves it to .state/parity-report.json (the switch-over gate reads it) and returns the process exit code. */
export function main(argv: string[]): number {
  // The repo root (dist/parity or src/parity, two levels up), where `genesis switchover` looks for the report.
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  let manifestPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') root = resolve(argv[++i] ?? '');
    else if (arg === '--manifest') manifestPath = resolve(argv[++i] ?? '');
    else throw new Error(`unknown argument: ${arg}`);
  }
  try {
    const manifestFile = manifestPath ?? resolve(root, 'docs/parity-manifest.yaml');
    const result = checkParity(loadManifest(manifestFile));
    process.stdout.write(renderParityReport(result));
    const reportPath = resolve(root, '.state/parity-report.json');
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, parityReportJson(result, new Date(), createHash('sha256').update(readFileSync(manifestFile)).digest('hex')));
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(`invalid manifest: ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
