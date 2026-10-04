#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printChecks, runChecks } from './check/index.js';

function getVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkgPath = join(here, '..', 'package.json');
  const raw = readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(raw) as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('package.json has no version');
  }
  return pkg.version;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(`${getVersion()}\n`);
    process.exitCode = 0;
    return;
  }

  if (args[0] === 'check') {
    let configPath: string | undefined;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      }
    }
    const report = await runChecks(configPath);
    const exitCode = printChecks(report);
    process.exitCode = exitCode;
    return;
  }

  process.stdout.write('genesis-engine: no command given. Try --version or check.\n');
  process.exitCode = 0;
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`error: ${detail}\n`);
  process.exitCode = 1;
});
