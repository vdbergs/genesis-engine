/**
 * Scriptable fake provider for tests.
 *
 * Lets every other module test against scripted model responses without
 * spending tokens or touching the network. Not for production use.
 */
import {
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  ProviderError,
  type StopReason,
  type TokenUsage,
} from './types.js';

/** One scripted step: either a response to return or an error to throw. */
export type FakeScriptEntry = ModelResponse | Error;

/**
 * `FakeProvider` replays a queue of scripted responses/errors in order and
 * records every request it receives, so tests can assert on what the caller
 * sent (model key, messages, effort, tools).
 */
export class FakeProvider implements ModelProvider {
  /** Every request received, in order. */
  readonly requests: ModelRequest[] = [];

  private readonly queue: FakeScriptEntry[] = [];

  constructor(script: readonly FakeScriptEntry[] = []) {
    this.queue.push(...script);
  }

  /** Append one scripted response or error. */
  enqueue(entry: FakeScriptEntry): void {
    this.queue.push(entry);
  }

  /** Append several scripted responses/errors. */
  enqueueMany(entries: readonly FakeScriptEntry[]): void {
    this.queue.push(...entries);
  }

  /** Number of scripted entries still queued. */
  get pending(): number {
    return this.queue.length;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    request.signal?.throwIfAborted();
    const next = this.queue.shift();
    if (next === undefined) {
      throw new ProviderError(
        'ProviderError',
        'FakeProvider script is empty: enqueue a response or error before calling complete().',
      );
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  }
}

/** Build a response with sensible defaults; override only what the test needs. */
export function createFakeResponse(overrides?: Partial<ModelResponse>): ModelResponse {
  const usage: TokenUsage = overrides?.usage ?? { input: 10, output: 5 };
  const stopReason: StopReason = overrides?.stopReason ?? 'stop';
  return {
    text: overrides?.text ?? 'fake response',
    toolCalls: overrides?.toolCalls ?? [],
    usage,
    stopReason,
  };
}
