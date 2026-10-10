/**
 * Laya adapter (`local-systemone`): the local decision model that answers choice, score and
 * yes/no questions with probabilities. It is called through Ollama (`local.ollama`) with the model
 * chosen per decision type from `local.laya`. Local, so it skips Headroom.
 *
 * Laya answers typed questions, so the dispatcher calls {@link LocalSystemOneProvider.decide}.
 * `complete` exists only to satisfy {@link ModelProvider} and always refuses.
 */

import { resolveKeepAlive, type LayaConfig, type LocalConfig } from '../config/types.js';
import { type ModelProvider, type ModelResponse, ProviderError } from './types.js';

/** Which dispatcher decision a question serves; it picks the Ollama model. */
export type LayaDecision = 'triage' | 'routing' | 'pass_fail';

export type LayaQuestion =
  | { kind: 'choice'; decision: LayaDecision; question: string; options: string[] }
  | { kind: 'score'; decision: LayaDecision; question: string }
  | { kind: 'noul'; decision: LayaDecision; question: string };

export type LayaAnswer =
  | { kind: 'choice'; choice: string; probability: number }
  | { kind: 'score'; score: number; probability: number }
  | { kind: 'noul'; probability: number };

/** Anything that can answer a typed Laya question; the dispatcher depends on this, not the adapter. */
export interface LayaDecider {
  decide(question: LayaQuestion, options?: { signal?: AbortSignal }): Promise<LayaAnswer>;
}

const PATH = '/api/chat';

/** The Ollama model tag for a decision type: its `models` entry, else the default `model`. */
export function modelFor(config: LayaConfig, decision: LayaDecision): string {
  return config.models?.[decision] ?? config.model;
}

function instructions(question: LayaQuestion): string {
  const probability = '"probability": <number from 0 to 1 for how confident you are>';
  if (question.kind === 'choice') {
    return `Answer with only JSON and no other text: {"choice": <exactly one of ${JSON.stringify(question.options)}>, ${probability}}`;
  }
  if (question.kind === 'score') {
    return `Answer with only JSON and no other text: {"score": <number from 0 to 1>, ${probability}}`;
  }
  return 'Answer with only JSON and no other text: {"probability": <number from 0 (certainly no) to 1 (certainly yes) that the answer is yes>}';
}

/** Laya answered, but the answer is unparseable, schema-invalid or not what was asked. */
export class LayaInvalidOutputError extends ProviderError {
  constructor(message: string) {
    super('ProviderError', message);
  }
}

/** Ollama could not be reached. */
export class LayaUnreachableError extends ProviderError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('ProviderError', message, options);
  }
}

function malformed(detail: string): ProviderError {
  return new LayaInvalidOutputError(`Laya returned a malformed answer: ${detail}`);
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
  private readonly config: LayaConfig;

  constructor(local: LocalConfig & { laya: LayaConfig }) {
    this.config = local.laya;
    this.endpoint = `${local.ollama.replace(/\/+$/, '')}${PATH}`;
  }

  async decide(question: LayaQuestion, options: { signal?: AbortSignal } = {}): Promise<LayaAnswer> {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelFor(this.config, question.decision),
          stream: false,
          format: 'json',
          keep_alive: resolveKeepAlive(this.config),
          messages: [{ role: 'user', content: `${question.question}\n\n${instructions(question)}` }],
        }),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(this.config.timeout_ms)])
          : AbortSignal.timeout(this.config.timeout_ms),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'unreachable';
      const message = `Laya is ${reason} at ${this.endpoint}`;
      throw reason === 'unreachable'
        ? new LayaUnreachableError(message, { cause: error })
        : new ProviderError('ProviderError', message, { cause: error });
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
    const content = (body as { message?: { content?: unknown } } | null)?.message?.content;
    if (typeof content !== 'string') throw malformed('no message content');
    let fields: unknown;
    try {
      fields = JSON.parse(content);
    } catch {
      throw malformed('message content is not JSON');
    }
    if (typeof fields !== 'object' || fields === null) throw malformed('message content is not an object');
    return parseAnswer(question, { ...fields, kind: question.kind });
  }

  async complete(): Promise<ModelResponse> {
    throw new ProviderError('ProviderError', 'Laya answers typed questions; call decide() instead of complete().');
  }
}
