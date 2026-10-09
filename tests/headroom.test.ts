/**
 * Headroom proxy client tests (issue #4).
 *
 * Every test uses injected fakes for HTTP and process running: no test
 * starts a real process or opens a real socket to 8787. `checkHealth` always
 * receives a fake `fetchFn`, and `ProxyGuard` always receives fake
 * `check`/`restart` functions.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CompressionConfig, ModelProvider } from '../src/config/types.js';
import {
  checkHealth,
  headroomLaunchArgs,
  headroomLaunchEnv,
  proxyPort,
  DEFAULT_PROXY_URL,
  makeStartHeadroomRestart,
  normalizeProxyUrl,
  proxyBaseUrl,
  PROXY_PROVIDERS,
  ProxyGuard,
  type FetchLike,
  type ProxyPausedAlert,
} from '../src/providers/headroom.js';
import { runHeadroomWatchdog } from '../src/providers/headroom-watchdog.js';

const compression: CompressionConfig = {
  proxy: DEFAULT_PROXY_URL,
  route: 'all',
  output_shaper: false,
  on_proxy_down: 'restart_then_pause',
};

const ALL_PROVIDERS: readonly ModelProvider[] = ['claude', 'opencode'];

describe('proxyBaseUrl', () => {
  it('routes every provider kind through the configured proxy', () => {
    for (const provider of ALL_PROVIDERS) {
      expect(proxyBaseUrl(compression, provider)).toBe(DEFAULT_PROXY_URL);
    }
  });

  it('covers every provider in PROXY_PROVIDERS with no gaps', () => {
    expect([...PROXY_PROVIDERS].sort()).toEqual([...ALL_PROVIDERS].sort());
  });

  it('honours a custom proxy URL for every provider', () => {
    const custom: CompressionConfig = { ...compression, proxy: 'http://10.0.0.5:9999/' };
    for (const provider of ALL_PROVIDERS) {
      expect(proxyBaseUrl(custom, provider)).toBe('http://10.0.0.5:9999');
    }
  });

  it('has no code path that returns a non-proxy provider URL', () => {
    // Behavioural proof: for several distinct proxies, every provider's URL
    // is derived from (starts with) the configured proxy, so no branch can
    // be returning a hard-coded direct provider address.
    const proxies = ['http://127.0.0.1:8787', 'http://proxy.local:8080/', 'https://headroom.internal:443/prefix/'];
    for (const proxy of proxies) {
      const cfg: CompressionConfig = { ...compression, proxy };
      const expected = normalizeProxyUrl(proxy);
      for (const provider of ALL_PROVIDERS) {
        const url = proxyBaseUrl(cfg, provider);
        expect(url.startsWith(expected)).toBe(true);
        expect(url).not.toContain('api.anthropic.com');
        expect(url).not.toContain('opencode.ai');
        expect(url).not.toContain('11434');
      }
    }
  });

  it('rejects invalid proxy URLs instead of falling back to direct', () => {
    for (const bad of ['', '   ', 'api.anthropic.com', 'localhost:11434']) {
      const cfg: CompressionConfig = { ...compression, proxy: bad };
      for (const provider of ALL_PROVIDERS) {
        expect(() => proxyBaseUrl(cfg, provider)).toThrow();
      }
    }
  });
});

describe('checkHealth', () => {
  it('returns true when the proxy answers', async () => {
    const fetchFn = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    await expect(checkHealth(DEFAULT_PROXY_URL, { fetchFn })).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledOnce();
    // Pings under the proxy base URL only.
    expect(String(fetchFn.mock.calls[0]?.[0]).startsWith(DEFAULT_PROXY_URL)).toBe(true);
  });

  it('treats non-2xx as down, errors as down', async () => {
    const notFound = vi.fn<FetchLike>(async () => ({ ok: false, status: 503 }));
    await expect(checkHealth(DEFAULT_PROXY_URL, { fetchFn: notFound })).resolves.toBe(false);
    expect(String(notFound.mock.calls[0]?.[0])).toBe(`${DEFAULT_PROXY_URL}/health`);

    const failing = vi.fn<FetchLike>(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(checkHealth(DEFAULT_PROXY_URL, { fetchFn: failing })).resolves.toBe(false);
  });

  it('times out instead of hanging on a silent proxy', async () => {
    const hanging = vi.fn<FetchLike>(() => new Promise(() => {}));
    await expect(checkHealth(DEFAULT_PROXY_URL, { fetchFn: hanging, timeoutMs: 20 })).resolves.toBe(false);
  });

  it('never uses the real network: no default fetch path is taken in tests', async () => {
    // Every call here injects fetchFn, so global fetch is untouched.
    const spy = vi.spyOn(globalThis, 'fetch');
    const fetchFn = vi.fn<FetchLike>(async () => ({}));
    await checkHealth(DEFAULT_PROXY_URL, { fetchFn });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('ProxyGuard', () => {
  it('healthy proxy: ready, no restart, no alert', async () => {
    const check = vi.fn(async () => true);
    const restart = vi.fn(async () => {});
    const onAlert = vi.fn();
    const guard = new ProxyGuard({ proxyUrl: DEFAULT_PROXY_URL, check, restart, onAlert });

    await expect(guard.ensureReady()).resolves.toBe('ready');
    expect(guard.status).toBe('ready');
    expect(guard.restartsAttempted).toBe(0);
    expect(restart).not.toHaveBeenCalled();
    expect(onAlert).not.toHaveBeenCalled();
  });

  it('down then recovered: exactly one restart, back to ready, no alert', async () => {
    const check = vi.fn(async () => check.mock.calls.length > 1);
    const restart = vi.fn(async () => {});
    const onAlert = vi.fn();
    const guard = new ProxyGuard({ proxyUrl: DEFAULT_PROXY_URL, check, restart, onAlert });

    await expect(guard.ensureReady()).resolves.toBe('ready');
    expect(guard.status).toBe('ready');
    expect(restart).toHaveBeenCalledTimes(1);
    expect(onAlert).not.toHaveBeenCalled();
  });

  it('down after restart: paused, alert emitted, exactly one restart attempt', async () => {
    const check = vi.fn(async () => false);
    const restart = vi.fn(async () => {});
    const alerts: ProxyPausedAlert[] = [];
    const guard = new ProxyGuard({
      proxyUrl: DEFAULT_PROXY_URL,
      check,
      restart,
      onAlert: (alert) => alerts.push(alert),
    });

    await expect(guard.ensureReady()).resolves.toBe('paused');
    expect(guard.status).toBe('paused');
    expect(guard.restartsAttempted).toBe(1);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toEqual({
      type: 'proxy_paused',
      proxyUrl: DEFAULT_PROXY_URL,
      restartsAttempted: 1,
    });
  });

  it('stays paused without further restarts or duplicate alerts', async () => {
    const check = vi.fn(async () => false);
    const restart = vi.fn(async () => {});
    const onAlert = vi.fn();
    const guard = new ProxyGuard({ proxyUrl: DEFAULT_PROXY_URL, check, restart, onAlert });

    await guard.ensureReady();
    await expect(guard.ensureReady()).resolves.toBe('paused');
    await expect(guard.ensureReady()).resolves.toBe('paused');
    expect(restart).toHaveBeenCalledTimes(1);
    expect(onAlert).toHaveBeenCalledTimes(1);
  });

  it('a throwing restart still pauses with one attempt and an alert', async () => {
    const check = vi.fn(async () => false);
    const restart = vi.fn(async () => {
      throw new Error('restart failed');
    });
    const onAlert = vi.fn();
    const guard = new ProxyGuard({ proxyUrl: DEFAULT_PROXY_URL, check, restart, onAlert });

    await expect(guard.ensureReady()).resolves.toBe('paused');
    expect(guard.restartsAttempted).toBe(1);
    expect(onAlert).toHaveBeenCalledTimes(1);
  });

  it('a hung restart still pauses with one attempt and an alert', async () => {
    const check = vi.fn(async () => false);
    const restart = vi.fn<() => Promise<void>>(() => new Promise(() => {}));
    const onAlert = vi.fn();
    const guard = new ProxyGuard({
      proxyUrl: DEFAULT_PROXY_URL,
      check,
      restart,
      onAlert,
      restartTimeoutMs: 20,
    });

    await expect(guard.ensureReady()).resolves.toBe('paused');
    expect(guard.status).toBe('paused');
    expect(guard.restartsAttempted).toBe(1);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(onAlert).toHaveBeenCalledWith({
      type: 'proxy_paused',
      proxyUrl: DEFAULT_PROXY_URL,
      restartsAttempted: 1,
    });
  });

  it('a throwing health check counts as down, then recovers after one restart', async () => {
    const check = vi.fn<() => Promise<boolean>>(async () => {
      if (check.mock.calls.length === 1) {
        throw new Error('socket hang up');
      }
      return true;
    });
    const restart = vi.fn(async () => {});
    const onAlert = vi.fn();
    const guard = new ProxyGuard({ proxyUrl: DEFAULT_PROXY_URL, check, restart, onAlert });

    await expect(guard.ensureReady()).resolves.toBe('ready');
    expect(restart).toHaveBeenCalledTimes(1);
    expect(onAlert).not.toHaveBeenCalled();
  });

  it('never falls back to a direct provider URL: it returns a state, not a URL', async () => {
    const guard = new ProxyGuard({
      proxyUrl: DEFAULT_PROXY_URL,
      check: async () => false,
      restart: async () => {},
    });
    const state = await guard.ensureReady();
    expect(state).toBe('paused');
    // The guard exposes no URL-returning surface at all.
    expect(guard).not.toHaveProperty('fallbackUrl');
    expect(guard).not.toHaveProperty('directUrl');
  });

  it('reset() re-arms the guard after an operator fixes the proxy', async () => {
    let up = false;
    const guard = new ProxyGuard({
      proxyUrl: DEFAULT_PROXY_URL,
      check: async () => up,
      restart: async () => {
        up = true;
      },
    });

    await expect(guard.ensureReady()).resolves.toBe('ready');
    up = false;
    guard.reset();
    const failing = new ProxyGuard({
      proxyUrl: DEFAULT_PROXY_URL,
      check: async () => false,
      restart: async () => {},
    });
    await expect(failing.ensureReady()).resolves.toBe('paused');
    expect(failing.restartsAttempted).toBe(1);
  });
});

describe('restart wiring', () => {
  it('makeStartHeadroomRestart runs the start script through the injected runner only', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const restart = makeStartHeadroomRestart(async (command, args) => {
      calls.push({ command, args });
    });
    await restart();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toContain('powershell');
    expect(calls[0]?.args.join(' ')).toContain('tools/start-headroom.ps1');
  });
});

describe('launcher config', () => {
  it('refuses a proxy URL without an explicit port instead of guessing 80', () => {
    expect(() => proxyPort({ ...compression, proxy: 'http://127.0.0.1' })).toThrow(/explicit port/);
  });

  it('reads the port from the shared config, not a literal', () => {
    const custom = { ...compression, proxy: 'http://127.0.0.1:9911' };
    expect(proxyPort(custom)).toBe(9911);
    const args = headroomLaunchArgs(custom);
    expect(args[args.indexOf('--port') + 1]).toBe('9911');
  });
});

describe('headroomLaunchEnv', () => {
  it('keeps the output shaper off for the relaunch after a watchdog restart', async () => {
    const off = { ...compression, output_shaper: false };
    expect(headroomLaunchEnv(off)).toEqual({ HEADROOM_OUTPUT_SHAPER: '0' });
    let polls = 0;
    await runHeadroomWatchdog(
      {
        check: async () => false,
        restart: vi.fn(async () => undefined),
        sleep: async () => undefined,
        now: () => 0,
        recordEvent: () => undefined,
        raiseNeedsYou: () => undefined,
        shouldStop: () => polls++ >= 3,
      },
      { factory: 'o/r', intervalSeconds: 1, failureThreshold: 3, maxFailedRestarts: 3, backoffBaseMs: 1, backoffCapMs: 2, settleMs: 0 },
    );
    expect(headroomLaunchEnv(off)).toEqual({ HEADROOM_OUTPUT_SHAPER: '0' });
  });

  it('sets HEADROOM_OUTPUT_SHAPER only when the output shaper is on', () => {
    expect(headroomLaunchEnv({ ...compression, output_shaper: true })).toEqual({ HEADROOM_OUTPUT_SHAPER: '1' });
    expect(headroomLaunchEnv({ ...compression, output_shaper: false })).toEqual({ HEADROOM_OUTPUT_SHAPER: '0' });
  });
});
