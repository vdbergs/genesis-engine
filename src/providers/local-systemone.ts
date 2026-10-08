/**
 * Laya adapter (`local-systemone`): the local decision model that answers choice, score and
 * yes/no questions with probabilities (tools/laya/server.py). Local, so it is called directly and
 * skips Headroom; the address comes from `local.laya`, never hard-coded.
 *
 * Laya answers typed questions, so the dispatcher calls {@link LocalSystemOneProvider.decide}.
 * `complete` exists only to satisfy {@link ModelProvider} and always refuses.
 */

import type { LayaConfig } from '../config/types.js';
import { type ModelProvider, type ModelResponse, ProviderError } from './types.js';

export type LayaQuestion =
  | { kind: 'choice'; question: string; options: string[] }
  | { kind: 'score'; question: string }
  | { kind: 'noul'; question: string };

export type LayaAnswer =
  | { kind: 'choice'; choice: string; probability: number }
  | { kind: 'score'; score: number; probability: number }
  | { kind: 'noul'; probability: number };

/** Anything that can answer a typed Laya question; the dispatcher depends on this, not the adapter. */
export interface LayaDecider {
  decide(question: LayaQuestion): Promise<LayaAnswer>;
}

const PATH = '/v1/systemone';

function malformed(detail: string): ProviderError {
  return new ProviderError('ProviderError', `Laya returned a malformed answer: ${detail}`);
}

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function parseAnswer(question: LayaQuestion, body: unknown): LayaAnswer {
  if (typeof body !== 'object' || body === null) {
    throw malformed('body is not an object');
  }
  const fields = body as Record<string, unknown>;
  if (fields.kind !== question.kind) {
    throw malformed(`expected kind ${question.kind}, got ${String(fields.kind)}`);
  }
  if (question.kind === 'choice') {
    if (typeof fields.choice !== 'string' || !question.options.includes(fields.choice)) {
      throw malformed('choice is not one of the options');
    }
    if (!isProbability(fields.probability)) throw malformed('probability must be between 0 and 1');
    return { kind: 'choice', choice: fields.choice, probability: fields.probability };
  }
  if (question.kind === 'score') {
    if (!isProbability(fields.score)) throw malformed('score must be between 0 and 1');
    if (!isProbability(fields.probability)) throw malformed('probability must be between 0 and 1');
    return { kind: 'score', score: fields.score, probability: fields.probability };
  }
  if (!isProbability(fields.probability)) throw malformed('probability must be between 0 and 1');
  return { kind: 'noul', probability: fields.probability };
}

export class LocalSystemOneProvider implements ModelProvider, LayaDecider {
  private readonly endpoint: string;

  constructor(private readonly config: LayaConfig) {
    this.endpoint = `${config.url.replace(/\/+$/, '')}${PATH}`;
  }

  async decide(question: LayaQuestion): Promise<LayaAnswer> {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(question),
        signal: AbortSignal.timeout(this.config.timeout_ms),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'unreachable';
      throw new ProviderError('ProviderError', `Laya is ${reason} at ${this.endpoint}`, { cause: error });
    }

    if (!response.ok) {
      throw new ProviderError('ProviderError', `Laya returned ${response.status}`);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new ProviderError('ProviderError', `Laya timed out at ${this.endpoint}`, { cause: error });
      }
      throw malformed(`body is not JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    return parseAnswer(question, body);
  }

  async complete(): Promise<ModelResponse> {
    throw new ProviderError('ProviderError', 'Laya answers typed questions; call decide() instead of complete().');
  }
}
