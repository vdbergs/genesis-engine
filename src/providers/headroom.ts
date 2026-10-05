/**
 * Headroom proxy client (principle 6: every model call goes through Headroom).
 *
 * Routing today (from `tools/start-headroom.ps1`, which runs a single
 * `headroom proxy --port 8787`):
 *
 * - Claude traffic (Anthropic API shape, e.g. `/v1/messages`) is served by the
 *   proxy itself; SDK clients point their Anthropic base URL at the proxy.
 * - Muse Spark traffic (OpenCode Zen, e.g. `/v1/responses`, `/chat`) is served
 *   by the same proxy process, which forwards upstream to the OpenCode Zen
 *   endpoint configured via `--openai-api-url`; OpenCode points
 *   `provider.opencode.options.baseURL` at the proxy.
 * - Ollama: the start script currently defines NO Ollama upstream route. Per
 *   the plan ("local models in Ollama connect to it directly rather than
 *   through a wrapper"), local models still point at the proxy base URL and
 *   the proxy handles them; adding an explicit Ollama upstream to the start
 *   script is future work. Until then the base URL below is the proxy itself,
 *   so no caller needs a direct Ollama address.
 *
 * The one rule this module enforces: every base URL returned here is derived
 * from `compression.proxy`. There is no code path that returns a direct
 * provider address, and `ProxyGuard` pauses instead of falling back to one.
 */

import type { CompressionConfig, ModelProvider } from '../config/types.js';

/** Default proxy address from the plan's config sketch (`compression.proxy`). */
export const DEFAULT_PROXY_URL = 'http://127.0.0.1:8787';

/** Default timeout for a single health ping, in milliseconds. */
export const HEALTH_TIMEOUT_MS = 2000;

/** Default bound for a single restart attempt, in milliseconds. */
export const RESTART_TIMEOUT_MS = 30000;

/** All provider kinds known to the orchestrator; each routes via the proxy. */
export const PROXY_PROVIDERS: readonly ModelProvider[] = [
  'claude',
  'opencode',
  'ollama',
  'local-systemone',
];

/**
 * Normalise a proxy URL: trim whitespace, drop trailing slashes, reject
 * empty or non-HTTP(S) values. Throws on invalid input so a bad config can
 * never silently become a direct provider URL.
 */
export function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) {
    throw new Error('Headroom proxy URL is empty');
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error(`Headroom proxy URL must be http(s): ${raw}`);
  }
  return trimmed;
}

/**
 * Base URL a provider kind must use. Always the configured proxy itself:
 *
 * - `claude`: SDKs set their Anthropic base URL to this (proxy serves the
 *   Anthropic API shape, e.g. `/v1/messages`, directly).
 * - `opencode`: OpenCode sets `provider.opencode.options.baseURL` to this
 *   (proxy serves the OpenAI-compatible shape and forwards to its configured
 *   Zen upstream).
 * - `ollama`: local models connect to this directly instead of a wrapper; no
 *   separate Ollama route exists in the start script yet (see module docs).
 * - `local-systemone`: same proxy base; `route: all` leaves no direct path.
 *
 * `provider` is accepted so callers route explicitly per model, and so tests
 * can prove every provider kind resolves under the proxy. It never changes
 * the result away from the proxy.
 */
export function proxyBaseUrl(compression: CompressionConfig, provider: ModelProvider): string {
  if (compression.route !== 'all') {
    throw new Error(`Refusing to route ${provider} outside the proxy (route=${compression.route})`);
  }
  void provider;
  return normalizeProxyUrl(compression.proxy);
}

/** Minimal HTTP surface `checkHealth` needs; satisfied by `fetch` or a fake. */
export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>;

export interface CheckHealthOptions {
  /** Override the HTTP call (tests inject a fake; defaults to global fetch). */
  fetchFn?: FetchLike;
  /** Ping timeout in milliseconds (default {@link HEALTH_TIMEOUT_MS}). */
  timeoutMs?: number;
}

/**
 * Ping the proxy's /health endpoint with a timeout. Healthy only on a 2xx
 * response; non-2xx statuses, network errors, rejections and timeouts count
 * as down.
 *
 * Never touches the network when a `fetchFn` fake is injected, so tests use
 * fakes and never open a real socket.
 */
export async function checkHealth(proxyUrl: string, options: CheckHealthOptions = {}): Promise<boolean> {
  const base = normalizeProxyUrl(proxyUrl);
  const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const fetchFn: FetchLike =
    options.fetchFn ??
    ((url, init) => {
      const globalFetch = (globalThis as { fetch?: unknown }).fetch;
      if (typeof globalFetch !== 'function') {
        throw new Error('No global fetch available; pass options.fetchFn');
      }
      return (globalFetch as FetchLike)(url, init);
    });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Headroom proxy health check timed out after ${timeoutMs}ms`)), timeoutMs);
      // Don't hold the process open for the timeout in Node.
      (timer as unknown as { unref?: () => void }).unref?.();
    });
    const attempt = (async () => fetchFn(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs) }))();
    const response = (await Promise.race([attempt, timeout])) as { ok?: boolean; status?: number } | undefined;
    const status = response?.status;
    return response?.ok === true || (typeof status === 'number' && status >= 200 && status < 300);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Port the proxy listens on, taken from `compression.proxy` (never a literal).
 * The URL must name its port: a default 80/443 is not where Headroom listens.
 */
export function proxyPort(compression: CompressionConfig): number {
  const url = new URL(normalizeProxyUrl(compression.proxy));
  if (!url.port) {
    throw new Error(`compression.proxy must include an explicit port: ${compression.proxy}`);
  }
  return Number(url.port);
}

/**
 * Port-bearing arguments the service launcher passes to `headroom`. The upstream
 * routing flags live in `tools/start-headroom.ps1`, which the launcher runs with this port.
 */
export function headroomLaunchArgs(compression: CompressionConfig): string[] {
  return ['proxy', '--port', String(proxyPort(compression))];
}

/**
 * Environment the service launcher sets for `headroom`: the output shaper is switched on by env var.
 * Always set explicitly, so a value left in the service's environment cannot turn it on.
 */
export function headroomLaunchEnv(compression: CompressionConfig): Record<string, string> {
  return { HEADROOM_OUTPUT_SHAPER: compression.output_shaper ? '1' : '0' };
}

/** Injectable restart command: re-runs the proxy start script, for example. */
export type RestartFn = () => Promise<void>;

/**
 * Injectable process runner behind restart commands (tests inject a fake).
 *
 * Contract: the runner MUST start `tools/start-headroom.ps1` detached and
 * resolve once the proxy has started (e.g. after spawning it in the
 * background and observing a successful health ping). The script runs
 * `headroom proxy` in the foreground, so waiting for process exit would hang
 * forever on a healthy proxy — and {@link ProxyGuard} bounds every restart
 * with a timeout, treating a hung runner exactly like a throwing restart.
 */
export type ProcessRunner = (command: string, args: readonly string[]) => Promise<void>;

/**
 * Build a restart command that re-runs `tools/start-headroom.ps1` through an
 * injected process runner. The runner is injectable so tests never start a
 * real process.
 *
 * The injected runner must start the script detached and resolve once the
 * proxy has started: the script runs `headroom proxy` in the foreground, so
 * a runner that waits for process exit would never resolve.
 */
export function makeStartHeadroomRestart(runner: ProcessRunner): RestartFn {
  return () => runner('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'tools/start-headroom.ps1']);
}

/** Guard lifecycle: `ready` serves traffic, `paused` stops and waits for a human. */
export type GuardState = 'ready' | 'paused';

/** Alert emitted when the guard pauses after its single restart attempt. */
export interface ProxyPausedAlert {
  type: 'proxy_paused';
  proxyUrl: string;
  restartsAttempted: number;
}

export interface ProxyGuardDeps {
  proxyUrl: string;
  /** Health probe, normally `() => checkHealth(proxyUrl, { fetchFn, timeoutMs })`. */
  check: () => Promise<boolean>;
  /** Single restart command, e.g. from {@link makeStartHeadroomRestart}. */
  restart: RestartFn;
  /** Called exactly once when the guard transitions to `paused`. */
  onAlert?: (alert: ProxyPausedAlert) => void;
  /** Bound for a single restart attempt in ms (default {@link RESTART_TIMEOUT_MS}). */
  restartTimeoutMs?: number;
}

/**
 * `on_proxy_down: restart_then_pause` (config sketch).
 *
 * On failure: attempt ONE restart, re-check, and if the proxy is still down
 * move to `paused` and emit an alert. The guard never falls back to a direct
 * provider URL — `ensureReady` returns a state, never a URL, and a paused
 * guard stays paused (no further restart attempts) until `reset()`.
 */
export class ProxyGuard {
  private state: GuardState = 'ready';
  private restarts = 0;
  private alerted = false;

  constructor(private readonly deps: ProxyGuardDeps) {
    this.deps = { ...deps, proxyUrl: normalizeProxyUrl(deps.proxyUrl) };
  }

  get status(): GuardState {
    return this.state;
  }

  /** Number of restart attempts made (at most one before pausing). */
  get restartsAttempted(): number {
    return this.restarts;
  }

  async ensureReady(): Promise<GuardState> {
    if (this.state === 'paused') {
      return this.state;
    }
    if (await this.safeCheck()) {
      return this.state;
    }
    this.restarts += 1;
    await this.safeRestart();
    if (await this.safeCheck()) {
      return this.state;
    }
    this.state = 'paused';
    if (!this.alerted) {
      this.alerted = true;
      this.deps.onAlert?.({
        type: 'proxy_paused',
        proxyUrl: this.deps.proxyUrl,
        restartsAttempted: this.restarts,
      });
    }
    return this.state;
  }

  /** Re-arm after an operator fixes the proxy; clears pause and counters. */
  reset(): void {
    this.state = 'ready';
    this.restarts = 0;
    this.alerted = false;
  }

  private async safeCheck(): Promise<boolean> {
    try {
      return await this.deps.check();
    } catch {
      return false;
    }
  }

  private async safeRestart(): Promise<void> {
    const timeoutMs = this.deps.restartTimeoutMs ?? RESTART_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Headroom proxy restart timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        // Don't hold the process open for the timeout in Node.
        (timer as unknown as { unref?: () => void }).unref?.();
      });
      await Promise.race([this.deps.restart(), timeout]);
    } catch {
      // A failed or timed-out restart is just "still down"; the re-check decides.
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
