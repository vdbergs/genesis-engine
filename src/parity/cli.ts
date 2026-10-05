/** Parity CLI: prints whether every seed-factory duty has a Genesis Engine replacement. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkParity, loadManifest } from './manifest.js';
import { renderParityReport } from './report.js';

/** Prints the parity report and returns the process exit code. */
export function main(argv: string[]): number {
  let root = process.cwd();
  let manifestPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') root = resolve(argv[++i] ?? '');
    else if (arg === '--manifest') manifestPath = resolve(argv[++i] ?? '');
    else throw new Error(`unknown argument: ${arg}`);
  }
  try {
    const result = checkParity(
      loadManifest(manifestPath ?? resolve(root, 'docs/parity-manifest.yaml')),
    );
    process.stdout.write(renderParityReport(result));
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(`invalid manifest: ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
