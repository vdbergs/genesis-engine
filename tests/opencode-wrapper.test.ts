/** OpenCode wrapper (issue #186). */
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CompressionConfig } from '../src/config/types.js';
import { CALLER_HEADER } from '../src/providers/client-factory.js';
import { buildOpenCodeLaunch, MUSE_SPARK_CALLER, startOpenCode } from '../src/providers/opencode-wrapper.js';

const compression: CompressionConfig = {
  proxy: 'http://127.0.0.1:8787',
  route: 'all',
  output_shaper: true,
  on_proxy_down: 'restart_then_pause',
};

interface SessionConfig {
  provider: { opencode: { options: { baseURL: string; headers: Record<string, string> } } };
}

function sessionConfig(env: Record<string, string>): SessionConfig {
  return JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as SessionConfig;
}

describe('buildOpenCodeLaunch', () => {
  it('points the model base URL at the proxy with compression on', () => {
    const launch = buildOpenCodeLaunch(compression, [], {});
    expect(launch.args.slice(0, 2)).toEqual(['wrap', 'opencode']);
    expect(launch.args).not.toContain('--no-optimize');
    expect(sessionConfig(launch.env).provider.opencode.options.baseURL).toBe(compression.proxy);
  });

  it('refuses a route that leaves the proxy', () => {
    expect(() => buildOpenCodeLaunch({ ...compression, route: 'direct' as 'all' }, [], {})).toThrow();
  });

  it('starts through the injected spawner', () => {
    const seen: string[][] = [];
    startOpenCode(compression, {
      args: ['run'],
      spawner: (launch) => {
        seen.push([launch.command, ...launch.args]);
        return {} as never;
      },
    });
    expect(seen).toEqual([['headroom', 'wrap', 'opencode', 'run']]);
  });
});

describe('caller tag against a stub proxy', () => {
  it('carries opencode-muse-spark on requests from a wrapped session', async () => {
    const received: IncomingHttpHeaders[] = [];
    const server = createServer((req, res) => {
      received.push(req.headers);
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const proxy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const launch = buildOpenCodeLaunch({ ...compression, proxy }, [], {});
      const { baseURL, headers } = sessionConfig(launch.env).provider.opencode.options;
      await (await fetch(`${baseURL}/v1/responses`, { method: 'POST', headers, body: '{}' })).text();
      expect(received).toHaveLength(1);
      expect(received[0]?.[CALLER_HEADER]).toBe(MUSE_SPARK_CALLER);
    } finally {
      server.close();
    }
  });
});

describe('every OpenCode start goes through the wrapper', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
    });
  }

  it('leaves no direct OpenCode start in src', () => {
    const direct = /(?:spawn|spawnSync|exec|execFile|execFileSync|fork)\s*\(\s*['"`][^'"`]*opencode/i;
    const offenders = sources(join(process.cwd(), 'src')).filter(
      (file) => !file.endsWith('opencode-wrapper.ts') && direct.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
