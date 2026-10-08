import { describe, expect, it } from 'vitest';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  agentEffortOption,
  buildAgentEnv,
  ClaudeAgentProvider,
  type AgentQuery,
  type ClaudeAgentConfig,
} from './claude-agent.js';
import { ProviderError } from './types.js';
import { createClaudeBackends } from './registry.js';

const config: ClaudeAgentConfig = {
  models: {
    sonnet: { id: 'claude-sonnet-5-5' },
    haiku: { id: 'claude-haiku-4-5-20251001' },
  },
  proxyUrl: 'http://127.0.0.1:8787/',
};

function success(text: string, extra: Record<string, unknown> = {}): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    stop_reason: 'end_turn',
    num_turns: 1,
    usage: { input_tokens: 12, output_tokens: 3 },
    ...extra,
  } as unknown as SDKMessage;
}

/** A fake `query` that records its calls and replays messages. */
function fakeQuery(messages: SDKMessage[]): {
  query: AgentQuery;
  calls: { prompt: string; options: Options }[];
} {
  const calls: { prompt: string; options: Options }[] = [];
  const query: AgentQuery = ({ prompt, options }) => {
    calls.push({ prompt, options: options ?? {} });
    return (async function* () {
      yield* messages;
    })();
  };
  return { query, calls };
}

const baseEnv = { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-secret', ANTHROPIC_AUTH_TOKEN: 'tok' };

describe('ClaudeAgentProvider', () => {
  it('returns text and usage from the result', async () => {
    const { query } = fakeQuery([success('ok')]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    const response = await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(response).toEqual({
      text: 'ok',
      toolCalls: [],
      stopReason: 'stop',
      usage: { input: 12, output: 3 },
    });
  });

  it('points the session at the Headroom proxy and drops API credentials', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    await new ClaudeAgentProvider(config, { query, env: baseEnv }).complete({ model: 'sonnet', prompt: 'hi' });
    const env = calls[0]!.options.env!;
    expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });

  it('keeps the API key in api_key mode', () => {
    const env = buildAgentEnv('http://127.0.0.1:8787', 'api_key', baseEnv);
    expect(env.ANTHROPIC_API_KEY).toBe('sk-secret');
    expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');
  });

  it('uses the model ID from config', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    const provider = new ClaudeAgentProvider(
      { ...config, models: { sonnet: { id: 'claude-sonnet-from-config' } } },
      { query, env: baseEnv },
    );
    await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(calls[0]!.options.model).toBe('claude-sonnet-from-config');
  });

  it('rejects a model key that is not in config', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    await expect(provider.complete({ model: 'nope', prompt: 'hi' })).rejects.toThrow(/Unknown Claude model/);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [undefined, 'medium'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'medium'],
    ['max', 'medium'],
  ])('sends explicit effort clamped to medium (%s -> %s)', async (requested, expected) => {
    const { query, calls } = fakeQuery([success('ok')]);
    await new ClaudeAgentProvider(config, { query, env: baseEnv }).complete({
      model: 'sonnet',
      prompt: 'hi',
      effort: requested,
    });
    expect(calls[0]!.options.effort).toBe(expected);
  });

  it('sends no effort for Haiku', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    await new ClaudeAgentProvider(config, { query, env: baseEnv }).complete({
      model: 'haiku',
      prompt: 'hi',
      effort: 'high',
    });
    expect(calls[0]!.options).not.toHaveProperty('effort');
  });

  it('runs with no tools, one turn, and no project settings', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    await new ClaudeAgentProvider(config, { query, env: baseEnv }).complete({ model: 'sonnet', prompt: 'hi' });
    expect(calls[0]!.options.tools).toEqual([]);
    expect(calls[0]!.options.maxTurns).toBe(1);
    expect(calls[0]!.options.settingSources).toEqual([]);
  });

  it('refuses requests that carry tools', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    await expect(
      provider.complete({ model: 'sonnet', prompt: 'hi', tools: [{ name: 'read_file' }] }),
    ).rejects.toThrow(/no tools/);
    expect(calls).toHaveLength(0);
  });

  it('splits system messages from the prompt', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    await new ClaudeAgentProvider(config, { query, env: baseEnv }).complete({
      model: 'sonnet',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'review this' },
      ],
    });
    expect(calls[0]!.prompt).toBe('review this');
    expect(calls[0]!.options.systemPrompt).toBe('be brief');
  });

  it('maps a rate limit to RateLimited', async () => {
    const { query } = fakeQuery([
      { type: 'assistant', error: 'rate_limit', message: { id: 'm1' } } as unknown as SDKMessage,
      success('', { is_error: true }),
    ]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    const error = await provider.complete({ model: 'sonnet', prompt: 'hi' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('RateLimited');
  });

  it('says to log in when authentication fails', async () => {
    const { query } = fakeQuery([
      { type: 'assistant', error: 'authentication_failed', message: { id: 'm1' } } as unknown as SDKMessage,
      success('', { is_error: true }),
    ]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    await expect(provider.complete({ model: 'sonnet', prompt: 'hi' })).rejects.toThrow(/not logged in/);
  });

  it('maps a refused proxy connection to ProxyUnavailable', async () => {
    const query: AgentQuery = () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8787');
    };
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    const error = await provider.complete({ model: 'sonnet', prompt: 'hi' }).catch((e: unknown) => e);
    expect((error as ProviderError).code).toBe('ProxyUnavailable');
  });

  it('throws without calling the SDK when already aborted', async () => {
    const { query, calls } = fakeQuery([success('ok')]);
    const provider = new ClaudeAgentProvider(config, { query, env: baseEnv });
    await expect(
      provider.complete({ model: 'sonnet', prompt: 'hi', signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe('agentEffortOption', () => {
  it('sends Haiku 5.5 an explicit effort, capped at medium, and Haiku 4.5 none', () => {
    expect(agentEffortOption('claude-haiku-5-5', 'high')).toEqual({ effort: 'medium' });
    expect(agentEffortOption('claude-haiku-5-5', undefined)).toEqual({ effort: 'medium' });
    expect(agentEffortOption('claude-haiku-4-5-20251001', 'medium')).toEqual({});
    expect(agentEffortOption('claude-sonnet-5-5', 'low')).toEqual({ effort: 'low' });
  });
});

describe('createClaudeBackends claude_auth', () => {
  const registryConfig = {
    models: { sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' } },
    compression: { proxy: 'http://127.0.0.1:8787' },
  };

  it('uses the Agent SDK provider by default', () => {
    expect(createClaudeBackends(registryConfig).claude).toBeInstanceOf(ClaudeAgentProvider);
  });

  it('keeps the Anthropic SDK provider behind api_key', () => {
    const backend = createClaudeBackends({ ...registryConfig, claude_auth: 'api_key' }).claude;
    expect(backend).not.toBeInstanceOf(ClaudeAgentProvider);
    expect(backend?.constructor.name).toBe('ClaudeProvider');
  });
});
