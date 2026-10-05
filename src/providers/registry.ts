/**
 * Provider registry: builds the right {@link ModelProvider} for a config
 * model key (e.g. `sonnet`, `muse`, `qwen`).
 *
 * Adapter slots for each provider kind are filled by later issues; until
 * then, kinds without an injected backend resolve to a stub that fails calls
 * with a clear `ProviderError` instead of touching the network. Unknown model
 * keys and unknown provider kinds throw a clear error at build time.
 *
 * Claude models are wrapped so every request carries an explicit effort,
 * clamped to the medium cap (plan principle 3).
 */
import { createClaudeProvider } from './claude.js';
import { createClaudeAgentProvider } from './claude-agent.js';
import { createModelClient } from './client-factory.js';
import type { ClaudeAuth, CompressionConfig } from '../config/types.js';
import { OllamaProvider } from './ollama.js';
import { OpenCodeProvider } from './opencode.js';
import type { HeadroomStats, SavingsLocation, SavingsRecorder } from '../savings/index.js';
import {
  clampClaudeEffort,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  ProviderError,
} from './types.js';

/** Provider kinds from the config sketch `models:` section. */
export const KNOWN_PROVIDER_KINDS = ['claude', 'opencode', 'ollama', 'local-systemone'] as const;

/** A provider kind the registry can route. */
export type ProviderKind = (typeof KNOWN_PROVIDER_KINDS)[number];

/** Minimal shape of one `models:` entry the registry needs. */
export interface RegistryModelEntry {
  provider: string;
  id: string;
  num_ctx?: number;
}

/** Minimal shape of the config the registry needs. */
export interface RegistryConfig {
  /** `subscription` (default): Agent SDK on the Claude Code login. `api_key`: Anthropic SDK. */
  claude_auth?: ClaudeAuth;
  models: Record<string, RegistryModelEntry>;
  compression?: {
    proxy: string;
  };
}

/**
 * Backends for each provider kind. Real adapters are filled in by later
 * issues; tests inject fakes here (e.g. `{ claude: new FakeProvider(...) }`).
 */
export type ProviderBackends = Partial<Record<ProviderKind, ModelProvider>>;

/** True when the kind names a Claude model (the only kind with effort). */
export function isClaudeKind(kind: string): kind is 'claude' {
  return kind === 'claude';
}

function isKnownKind(kind: string): kind is ProviderKind {
  return (KNOWN_PROVIDER_KINDS as readonly string[]).includes(kind);
}

/**
 * Decorator that stamps an explicit, clamped effort onto every Claude
 * request before delegating to the inner provider.
 */
export class ClaudeEffortProvider implements ModelProvider {
  constructor(private readonly inner: ModelProvider) {}

  complete(request: ModelRequest): Promise<ModelResponse> {
    return this.inner.complete({ ...request, effort: clampClaudeEffort(request.effort) });
  }
}

/** The output shaper's repo-side step: reads its stats from a response; may throw. */
export interface OutputShaperStep {
  read(response: ModelResponse): HeadroomStats | undefined;
  logger: { warn: (message: string) => void };
}

/** Default step: the stats the adapter parsed from the response headers. */
export function headerShaperStep(logger: { warn: (message: string) => void } = console): OutputShaperStep {
  return { read: (response) => response.headroom, logger };
}

/**
 * Decorator that records one savings record per completed call: the caller from the request, the
 * model key, and Headroom's stats when the adapter read them from the response.
 */
export class SavingsRecordingProvider implements ModelProvider {
  constructor(
    private readonly inner: ModelProvider,
    private readonly recorder: SavingsRecorder,
    private readonly location: SavingsLocation,
    private readonly shaper: OutputShaperStep | undefined = undefined,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const response = await this.inner.complete(request);
    let stats = response.headroom;
    let shaped: boolean | undefined;
    if (this.shaper) {
      // The shaper runs in the Headroom proxy; this reads what it reported. A failure here must
      // never touch the response: it comes back as the upstream sent it.
      try {
        stats = this.shaper.read(response);
        shaped = stats?.tokensOutBefore !== undefined && stats.tokensOutAfter !== undefined;
        if (!shaped) this.shaper.logger.warn(`Output shaper reported no token counts for model "${request.model}"`);
      } catch (error) {
        shaped = false;
        stats = response.headroom;
        this.shaper.logger.warn(
          `Output shaper failed for model "${request.model}"; returning the raw response: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    this.recorder.record({
      caller: request.caller,
      model: request.model,
      location: this.location,
      stats,
      shaped,
    });
    return response;
  }
}

/** Placeholder for adapter slots later issues will fill; never touches the network. */
class UnimplementedAdapter implements ModelProvider {
  constructor(
    private readonly kind: string,
    private readonly modelKey: string,
  ) {}

  async complete(): Promise<ModelResponse> {
    throw new ProviderError(
      'ProviderError',
      `No adapter for provider "${this.kind}" (model "${this.modelKey}") is implemented yet. ` +
        `Inject one via ProviderBackends or wait for the adapter issue to land.`,
    );
  }
}

export interface CreateProviderOptions {
  /** Compression config for Ollama and other local providers (optional for testing). */
  compression?: CompressionConfig;
  /** When set, every call through the returned provider is recorded for Headroom savings. */
  savings?: SavingsRecorder;
  /** Replaces the default shaper step when `compression.output_shaper` is on (tests inject one). */
  shaperStep?: OutputShaperStep;
}

/**
 * Create the Claude provider backend from the config.
 *
 * Builds a Claude provider that can handle all Claude models in the config,
 * routing through the Headroom proxy. `claude_auth: subscription` (the default)
 * uses the Agent SDK on the Claude Code login; `api_key` keeps the Anthropic SDK. Returns a ProviderBackends object that
 * can be passed to `createProvider`.
 *
 * @throws Error if `compression.proxy` is not set in the config.
 */
export function createClaudeBackends(config: RegistryConfig): ProviderBackends {
  if (!config.compression?.proxy) {
    throw new Error('compression.proxy must be set to create Claude backends');
  }
  const proxyUrl = createModelClient('claude', {
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
    ...config.compression,
  }).baseUrl;

  const backends: ProviderBackends = {};
  const claudeModels: Record<string, { id: string }> = {};

  for (const [modelKey, entry] of Object.entries(config.models)) {
    if (entry.provider === 'claude') {
      claudeModels[modelKey] = { id: entry.id };
    }
  }

  if (Object.keys(claudeModels).length > 0) {
    backends.claude =
      config.claude_auth === 'api_key'
        ? createClaudeProvider({ models: claudeModels }, proxyUrl)
        : createClaudeAgentProvider({ models: claudeModels, proxyUrl, auth: 'subscription' });
  }

  return backends;
}

/**
 * Build the provider for a config model key.
 *
 * @throws Error with the known model keys when `modelKey` is not configured.
 * @throws Error with the known provider kinds when the entry names an unknown kind.
 */
export function createProvider(
  modelKey: string,
  config: RegistryConfig,
  backends: ProviderBackends = {},
  options: CreateProviderOptions = {},
): ModelProvider {
  const entry = config.models[modelKey];
  if (entry === undefined) {
    const known = Object.keys(config.models).join(', ') || '(none)';
    throw new Error(`Unknown model "${modelKey}". Known models: ${known}.`);
  }
  if (!isKnownKind(entry.provider)) {
    throw new Error(
      `Unknown provider kind "${entry.provider}" for model "${modelKey}". ` +
        `Known kinds: ${KNOWN_PROVIDER_KINDS.join(', ')}.`,
    );
  }

  let backend = backends[entry.provider];
  if (backend === undefined) {
    if (entry.provider === 'ollama' && options.compression) {
      const ollamaEntry = entry as RegistryModelEntry & { provider: 'ollama' };
      backend = new OllamaProvider(
        options.compression,
        {
          provider: 'ollama',
          id: ollamaEntry.id,
          num_ctx: ollamaEntry.num_ctx ?? 65536,
        },
      );
    } else if (entry.provider === 'opencode' && options.compression) {
      const opencodeEntry = entry as RegistryModelEntry & { provider: 'opencode' };
      backend = new OpenCodeProvider(
        options.compression,
        {
          provider: 'opencode',
          id: opencodeEntry.id,
        },
      );
    } else {
      backend = new UnimplementedAdapter(entry.provider, modelKey);
    }
  }

  if (options.savings) {
    const local = entry.provider === 'ollama' || entry.provider === 'local-systemone';
    const shaper = options.compression?.output_shaper ? (options.shaperStep ?? headerShaperStep()) : undefined;
    backend = new SavingsRecordingProvider(backend, options.savings, local ? 'local' : 'cloud', shaper);
  }
  if (isClaudeKind(entry.provider)) {
    return new ClaudeEffortProvider(backend);
  }
  return backend;
}
