import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentQuery, ClaudeAgentConfig } from '../providers/claude-agent.js';
import { checkQaEvidence, parseQaResult, qaPrompt, qaSystem, runAgentQa, softenQaFail, type QaResult } from './agentQa.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-qa-'));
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

const VERDICT = '{"verdict":"fail","notes":["The button does nothing"],"files":[".state/qa/7/button.png"]}';

describe('runAgentQa', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('runs through the proxy on the qa model and parses the verdict and files', async () => {
    const worktree = tempDir();
    const screenshotDir = path.join(worktree, 'shots');
    const { query, calls } = scripted([result(`Done. ${VERDICT}`)]);

    const qa = await runAgentQa({ worktree, config, roleConfig, system: 'SYS', prompt: 'CHECK', screenshotDir, query, env: { PATH: '/bin' } });

    expect(qa).toEqual({ verdict: 'fail', notes: ['The button does nothing'], files: ['.state/qa/7/button.png'] });
    const { prompt, options } = calls[0]!;
    expect(prompt).toBe('CHECK');
    expect(options.model).toBe('claude-sonnet-5-5');
    expect(options.cwd).toBe(worktree);
    expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: 'SYS' });
    expect(options.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');
  });

  it('allows reads and the QA commands, denies writes outside the screenshot folder and other commands', async () => {
    const worktree = tempDir();
    const screenshotDir = path.join(worktree, 'shots');
    const { query, calls } = scripted([result(VERDICT)]);
    await runAgentQa({ worktree, config, roleConfig, system: 'S', prompt: 'P', screenshotDir, query });

    const canUse = calls[0]!.options.canUseTool!;
    const signal = new AbortController().signal;
    const behavior = async (tool: string, input: Record<string, unknown>) => (await canUse(tool, input, { signal } as never))?.behavior;
    expect(await behavior('Grep', { pattern: 'x', path: 'src' })).toBe('allow');
    expect(await behavior('Read', { file_path: '../outside.txt' })).toBe('deny');
    expect(await behavior('Write', { file_path: path.join(screenshotDir, 'a.png') })).toBe('allow');
    expect(await behavior('Write', { file_path: path.join(worktree, 'src', 'a.ts') })).toBe('deny');
    expect(await behavior('Write', { file_path: path.join(screenshotDir, '..', 'a.ts') })).toBe('deny');
    expect(await behavior('Edit', { file_path: 'src/a.ts' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npm run dev' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npm run dev -w client' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx vite' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx playwright test qa.spec.ts' })).toBe('allow');
    expect(await behavior('Bash', { command: 'rm -rf src' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx playwright test && git push' })).toBe('deny');
    expect(await behavior('Bash', { command: 'curl http://example.com' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx playwright test\nrm -rf src' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx playwright test\r\nrm -rf src' })).toBe('deny');
    expect(await behavior('Bash', { command: 'npx tsx src/cli/../x.ts' })).toBe('deny');
  });

  it('allows the changed tests, the CLI and the PowerShell parse check, but not the whole suite or writes', async () => {
    const worktree = tempDir();
    const { query, calls } = scripted([result(VERDICT)]);
    await runAgentQa({ worktree, config, roleConfig, system: 'S', prompt: 'P', screenshotDir: path.join(worktree, 'shots'), query });
    const canUse = calls[0]!.options.canUseTool!;
    const signal = new AbortController().signal;
    const behavior = async (command: string) => (await canUse('Bash', { command }, { signal } as never))?.behavior;
    const parse = (file: string, tail = '') => `powershell -NoProfile -Command "[System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$null)${tail}"`;

    expect(await behavior('npx vitest run src/a.test.ts src/b.test.ts')).toBe('allow');
    expect(await behavior('node dist/cli.js board')).toBe('allow');
    expect(await behavior(parse('scripts/run.ps1'))).toBe('allow');
    expect(await behavior('npx vitest run')).toBe('deny');
    expect(await behavior('npx vitest')).toBe('deny');
    expect(await behavior('npx vitest run -u src/a.test.ts')).toBe('deny');
    expect(await behavior('npx vitest run --coverage src/a.test.ts')).toBe('deny');
    expect(await behavior('npx vitest run src/a.test.ts && rm -rf src')).toBe('deny');
    expect(await behavior(parse('scripts/run.ps1', '; Remove-Item x'))).toBe('deny');
    expect(await behavior(parse('scripts/run.txt'))).toBe('deny');
  });

  describe('stops the app it started', () => {
    const base = { config, roleConfig, system: 'S', prompt: 'P', screenshotDir: 'shots' };
    const app = () => {
      const stop = vi.fn();
      return { stop, startApp: async () => ({ url: 'http://localhost:5400', stop }) };
    };

    it('when QA passes and when it fails, and tells the agent the URL', async () => {
      for (const verdict of ['pass', 'fail']) {
        const { stop, startApp } = app();
        const { query, calls } = scripted([result(`{"verdict":"${verdict}","notes":[],"files":[]}`)]);
        await runAgentQa({ ...base, worktree: tempDir(), query, startApp });
        expect(stop).toHaveBeenCalledTimes(1);
        expect(calls[0]!.prompt).toContain('http://localhost:5400');
      }
    });

    it('when the reply is unparseable or the session throws', async () => {
      const unparseable = app();
      await expect(runAgentQa({ ...base, worktree: tempDir(), query: scripted([result('fine')]).query, startApp: unparseable.startApp })).rejects.toThrow();
      expect(unparseable.stop).toHaveBeenCalledTimes(1);

      const thrown = app();
      const query: AgentQuery = () => {
        throw new Error('boom');
      };
      await expect(runAgentQa({ ...base, worktree: tempDir(), query, startApp: thrown.startApp })).rejects.toThrow('boom');
      expect(thrown.stop).toHaveBeenCalledTimes(1);
    });
  });

  it('throws when the reply is not a verdict', async () => {
    const { query } = scripted([result('Looks fine to me')]);
    await expect(runAgentQa({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', screenshotDir: 'shots', query })).rejects.toThrow(/verdict/);
  });

  it('throws when the session fails', async () => {
    const failed = { type: 'result', subtype: 'error_max_turns', is_error: true, session_id: 's1' } as unknown as SDKMessage;
    const { query } = scripted([failed]);
    await expect(runAgentQa({ worktree: tempDir(), config, roleConfig, system: 'S', prompt: 'P', screenshotDir: 'shots', query })).rejects.toThrow();
  });
});

describe('qaPrompt', () => {
  const input = { title: 'Add a button', body: 'It should save', diff: 'DIFF', screenshotDir: '.state/qa/7' };

  it('sends a UI change to the browser in fixture mode with screenshots, and anything else to the CLI or an endpoint', () => {
    const ui = qaPrompt({ ...input, ui: true });
    const plain = qaPrompt({ ...input, ui: false });

    expect(ui).toContain('Playwright');
    expect(ui).toContain('fixture mode');
    expect(ui).toContain('.state/qa/7');
    expect(plain).not.toContain('Playwright');
    expect(plain).toContain('read-only checks');
    expect(ui).toContain('DIFF');
    expect(qaSystem()).toContain('"verdict"');
  });
});

describe('checkQaEvidence', () => {
  const pass = (notes: string[], files: string[]) => ({ verdict: 'pass' as const, notes, files });

  it('fails a UI change with no screenshots', () => {
    expect(checkQaEvidence(pass(['could not run anything'], []), { ui: true })).toEqual([expect.stringContaining('No screenshots')]);
  });

  it('does not ask a non-UI change for screenshots', () => {
    expect(checkQaEvidence(pass(['ran the CLI'], []), { ui: false })).toEqual([]);
  });

  it('quotes a mismatch against the reference table', () => {
    const reasons = checkQaEvidence(pass(['mismatch: "HQ on the bottom-left corner" it is top-right'], ['qa/home.png']), { ui: true });
    expect(reasons).toEqual(['Does not match the approved plan: "HQ on the bottom-left corner" it is top-right']);
  });

  it('passes screenshots with no mismatch', () => {
    expect(checkQaEvidence(pass(['HQ bottom-left: matches'], ['qa/home.png', 'qa/phone.png']), { ui: true })).toEqual([]);
  });
});

describe('parseQaResult', () => {
  it('reads pass and fail, and rejects anything else', () => {
    expect(parseQaResult('{"verdict":"pass","notes":["ok"]}')).toEqual({ verdict: 'pass', notes: ['ok'], files: [] });
    expect(parseQaResult('{"verdict":"approve"}')).toBeUndefined();
    expect(parseQaResult('not json')).toBeUndefined();
  });
});

describe('softenQaFail', () => {
  const fail = (notes: string[]): QaResult => ({ verdict: 'fail', notes, files: [] });

  it('turns a non-UI fail that only could not run something into a pass with a note', () => {
    const softened = softenQaFail(fail(['Could not run the script: no shell']), { ui: false });
    expect(softened.verdict).toBe('pass');
    expect(softened.notes).toEqual(['not verified: Could not run the script: no shell']);
  });

  it('keeps a named defect, and any UI fail', () => {
    const defect = fail(['defect: the test in src/a.test.ts fails', 'could not run the rest']);
    expect(softenQaFail(defect, { ui: false })).toBe(defect);
    const ui = fail(['could not start the app']);
    expect(softenQaFail(ui, { ui: true })).toBe(ui);
  });
});

describe('qaPrompt evidence', () => {
  const input = { title: 'T', body: 'B', diff: 'DIFF', screenshotDir: 'shots' };

  it('gives a non-UI change the verify output and the verdicts', () => {
    const prompt = qaPrompt({ ...input, ui: false, evidence: { verify: 'VERIFY OK', reviewer: ['R note'], critic: ['C note'] } });
    expect(prompt).toContain('VERIFY OK');
    expect(prompt).toContain('- R note');
    expect(prompt).toContain('- C note');
    expect(prompt).toContain('npx vitest run');
  });

  it('keeps the screenshot rules for a UI change', () => {
    expect(qaPrompt({ ...input, ui: true })).toContain('No screenshots means a fail.');
  });
});
