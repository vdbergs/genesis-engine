/**
 * Laya warm-up: at start, one small prompt goes to each configured Ollama model (gemma, qwen) so the first
 * decisions do not pay for a cold model load and time out. It runs in the background and never blocks or
 * fails startup. Requests go straight to `local.ollama`, like `OllamaProvider`; Headroom is skipped.
 */

import { resolveKeepAlive, type GenesisConfig } from '../config/types.js';
import { createLocalModelClient } from '../providers/client-factory.js';

export interface LayaWarmup {
  /** Settles when every warm-up call has finished or failed; it never rejects. */
  readonly done: Promise<void>;
  /** True once warm-up has finished (or is switched off). */
  isWarm(): boolean;
}

export interface WarmupOptions {
  fetchFn?: typeof fetch;
  log?: (message: string) => void;
  now?: () => number;
  /** Give up on a call after this many ms, so a hung Ollama does not keep the guard cold. */
  timeoutMs?: number;
}

/** Start the warm-up calls without waiting for them. */
export function startLayaWarmup(config: GenesisConfig, options: WarmupOptions = {}): LayaWarmup {
  const { fetchFn = fetch, log = (message: string) => console.log(message), now = Date.now, timeoutMs = 120_000 } = options;
  // No Laya section means no Laya decisions, so there is nothing to warm up.
  if (!config.local.laya || config.local.laya.warmup?.enabled === false) return { done: Promise.resolve(), isWarm: () => true };

  const keepAlive = resolveKeepAlive(config.local.laya);
  log(`Laya: Ollama keep_alive=${keepAlive}`);
  const base = createLocalModelClient(config.local).ollamaUrl;
  const models = new Map<string, number | undefined>();
  for (const model of Object.values(config.models)) {
    if (model.provider === 'ollama') models.set(model.id, model.num_ctx);
  }

  let warm = false;
  const warmOne = async (id: string, numCtx: number | undefined): Promise<void> => {
    const started = now();
    try {
      const response = await fetchFn(`${base}/api/chat`, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: id,
          messages: [{ role: 'user', content: 'ping' }],
          stream: false,
          keep_alive: keepAlive,
          options: { num_predict: 1, ...(numCtx !== undefined && { num_ctx: numCtx }) },
        }),
      });
      const seconds = ((now() - started) / 1000).toFixed(1);
      log(response.ok === false ? `Laya warm-up: ${id} answered ${response.status} after ${seconds}s` : `Laya warm-up: ${id} ${seconds}s`);
    } catch (error) {
      log(`Laya warm-up: ${id} failed (${error instanceof Error ? error.message : String(error)})`);
    }
  };

  const done = Promise.all([...models].map(([id, numCtx]) => warmOne(id, numCtx))).then(() => {
    warm = true;
  });
  return { done, isWarm: () => warm };
}
