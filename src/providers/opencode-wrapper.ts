/**
 * The one place the factory starts OpenCode (Muse Spark sessions).
 *
 * Sessions run under `headroom wrap opencode` so compression is on, with the
 * model base URL pointed at the Headroom proxy and a caller tag so savings
 * records carry `opencode-muse-spark`. `tests/opencode-wrapper.test.ts`
 * fails when any other source file starts OpenCode directly.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { CompressionConfig } from '../config/types.js';
import { createModelClient } from './client-factory.js';

/** Caller recorded on savings records from Muse Spark sessions. */
export const MUSE_SPARK_CALLER = 'opencode-muse-spark';

/** Command, args and environment that start one wrapped OpenCode session. */
export interface OpenCodeLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * Build the launch for a wrapped Muse Spark session. `headroom wrap` leaves
 * compression on (no `--no-optimize`); the inline OpenCode config sets
 * `provider.opencode.options.baseURL` to the proxy and tags every request.
 */
export function buildOpenCodeLaunch(
  compression: CompressionConfig,
  extraArgs: readonly string[] = [],
  baseEnv: NodeJS.ProcessEnv = process.env,
): OpenCodeLaunch {
  const client = createModelClient('opencode', compression);
  const config = {
    provider: {
      opencode: {
        options: {
          baseURL: client.baseUrl,
          headers: client.headers(MUSE_SPARK_CALLER),
        },
      },
    },
  };
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) env[key] = value;
  }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  return { command: 'headroom', args: ['wrap', 'opencode', ...extraArgs], env };
}

/** Injectable process starter (tests inject a fake). */
export type OpenCodeSpawner = (launch: OpenCodeLaunch, cwd?: string) => ChildProcess;

const spawnLaunch: OpenCodeSpawner = (launch, cwd) =>
  spawn(launch.command, launch.args, { cwd, env: launch.env, stdio: 'inherit', shell: false });

/** Start a wrapped Muse Spark OpenCode session. */
export function startOpenCode(
  compression: CompressionConfig,
  options: { args?: readonly string[]; cwd?: string; spawner?: OpenCodeSpawner } = {},
): ChildProcess {
  const launch = buildOpenCodeLaunch(compression, options.args);
  return (options.spawner ?? spawnLaunch)(launch, options.cwd);
}
