import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentQuery, ClaudeAgentConfig } from '../providers/claude-agent.js';
import { artistPrompt, artistSystem, parseArtistResult, runAgentArtist } from './agentArtist.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-artist-'));
  dirs.push(dir);
  return dir;
}

const config: ClaudeAgentConfig = {
  models: { sonnet: { id: 'claude-sonnet-5-5' } },
  proxyUrl: 'http://127.0.0.1:8787',
};
const roleConfig = { model: 'sonnet' as const, effort: 'medium' as const };

function result(text: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: 's1',
    usage: { input_tokens: 100, output_tokens: 20 },
  } as unknown as SDKMessage;
}

function scripted(messages: SDKMessage[]): { query: AgentQuery; calls: { prompt: string; options: Options }[] } {
  const calls: { prompt: string; options: Options }[] = [];
  const query: AgentQuery = ({ prompt, options }) => {
    calls.push({ prompt, options: options ?? {} });
    return (async function* () {
      yield* messages;
    })();
  };
  return { query, calls };
}

const REPLY = '{"summary":"A grey login form","files":["login.svg"]}';

describe('runAgentArtist', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  async function run(reply: string) {
    const worktree = tempDir();
    const outputDir = path.join(tempDir(), 'design');
    const { query, calls } = scripted([result(reply)]);
    const promise = runAgentArtist({ worktree, config, roleConfig, system: 'SYS', prompt: 'DESIGN', outputDir, query, env: { PATH: '/bin' } });
    return { promise, calls, worktree, outputDir };
  }

  it('runs through the proxy in its output folder on the artist model and parses the reply', async () => {
    const { promise, calls, outputDir } = await run(`Done. ${REPLY}`);

    await expect(promise).resolves.toEqual({ summary: 'A grey login form', files: ['login.svg'] });
    const options = calls[0]!.options;
    expect(options.model).toBe('claude-sonnet-5-5');
    expect(options.effort).toBe('medium');
    expect(options.cwd).toBe(outputDir);
    expect(options.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');
    expect(options.tools).toEqual(['Read', 'Glob', 'Grep', 'Write']);
  });

  it('cannot write outside its output folder, nor use Bash or Edit', async () => {
    const { promise, calls, outputDir } = await run(REPLY);
    await promise;
    const canUse = calls[0]!.options.canUseTool!;
    const signal = new AbortController().signal;
    const ask = async (toolName: string, input: Record<string, unknown>) => ({ behavior: (await canUse(toolName, input, { signal } as never))?.behavior });

    expect((await ask('Write', { file_path: path.join(outputDir, 'login.svg') })).behavior).toBe('allow');
    expect((await ask('Write', { file_path: 'login.svg' })).behavior).toBe('allow');
    expect((await ask('Write', { file_path: '../x' })).behavior).toBe('deny');
    expect((await ask('Write', { file_path: path.join(outputDir, '..', 'x.svg') })).behavior).toBe('deny');
    expect((await ask('Write', { file_path: path.join(tmpdir(), 'elsewhere.svg') })).behavior).toBe('deny');
    expect((await ask('Write', { file_path: `${outputDir}-evil${path.sep}x.svg` })).behavior).toBe('deny');
    expect((await ask('Write', {})).behavior).toBe('deny');
    expect((await ask('Bash', { command: 'ls' })).behavior).toBe('deny');
    expect((await ask('Edit', { file_path: path.join(outputDir, 'a.svg') })).behavior).toBe('deny');
  });

  it('throws on a reply that is not a result', async () => {
    const { promise } = await run('I made something nice');
    await expect(promise).rejects.toThrow(/did not reply with a result/);
  });
});

describe('artist prompts and reply', () => {
  it('asks for greybox markup and puts the request and output folder in the prompt', () => {
    expect(artistSystem()).toMatch(/greybox/i);
    const prompt = artistPrompt({ title: 'Login', need: 'A form', why: 'To confirm', outputDir: '/out' });
    expect(prompt).toContain('Login');
    expect(prompt).toContain('A form');
    expect(prompt).toContain('To confirm');
    expect(prompt).toContain('/out');
  });

  it('parses summary and files and rejects other text', () => {
    expect(parseArtistResult('{"summary":"s","files":["a.svg",3]}')).toEqual({ summary: 's', files: ['a.svg'] });
    expect(parseArtistResult('{"files":[]}')).toBeUndefined();
    expect(parseArtistResult('no json')).toBeUndefined();
  });
});
