import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveConfigPatch, publicConfig } from './edit.js';
import { loadConfig } from './load.js';
import { testConfig } from './test-config.js';

const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'genesis.config.yaml');

describe('saveConfigPatch', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-config-'));
    file = join(dir, 'genesis.config.yaml');
    copyFileSync(SHIPPED, file);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('saves a valid change that loads back, keeping comments and a .bak of the old file', () => {
    const original = readFileSync(file, 'utf8');
    const result = saveConfigPatch(file, {
      changes: { factories: { 'owner/repo': { tier: 'gold' } }, roles: { worker: { model: 'sonnet' } } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changed.sort()).toEqual(['factories', 'roles']);
    expect(result.applied.sort()).toEqual(['factories', 'roles']);
    expect(result.restartRequired).toEqual([]);

    const reloaded = loadConfig(file);
    expect(reloaded.factories?.['owner/repo']?.tier).toBe('gold');
    expect(reloaded.roles.worker.model).toBe('sonnet');
    expect(readFileSync(file, 'utf8')).toContain('# Genesis Engine default config.');
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(original);
  });

  it('reports sections that need a restart', () => {
    const result = saveConfigPatch(file, { changes: { tools: { command_timeout_ms: 60000 } } });
    expect(result).toMatchObject({ ok: true, applied: [], restartRequired: ['tools'] });
  });

  it('removes a key when the patch value is null', () => {
    const result = saveConfigPatch(file, { changes: { tiers: { bronze: { max_rung: null } } } });
    // Without max_rung, Bronze's ladder reaches Opus, so the guardrail refuses it.
    expect(result.ok).toBe(false);
    const ok = saveConfigPatch(file, { changes: { tiers: { gold: { start_rung: null } } } });
    expect(ok.ok).toBe(true);
    expect(loadConfig(file).tiers.gold.start_rung).toBeUndefined();
  });

  it('returns field errors for invalid values and leaves the file untouched', () => {
    const original = readFileSync(file, 'utf8');
    const typed = saveConfigPatch(file, { changes: { usage: { weekly_limit_default: 'lots' } } });
    expect(typed.ok).toBe(false);
    if (typed.ok) return;
    expect(typed.errors[0]).toMatchObject({ path: 'usage.weekly_limit_default', kind: 'validation' });

    const result = saveConfigPatch(file, { changes: { roles: { worker: { model: 'nonesuch' } } } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]?.path).toBe('roles.worker.model');
    expect(result.errors[0]?.message).toContain('unknown model');
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readdirSync(dir)).toEqual(['genesis.config.yaml']);
  });

  it('refuses guardrail breaks with the reason, and honours an explicit raise', () => {
    const refused = saveConfigPatch(file, { changes: { usage: { weekly_limit_default: 0.7 } } });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.errors[0]).toMatchObject({ path: 'usage.weekly_limit_default', kind: 'guardrail' });

    const raised = saveConfigPatch(file, {
      changes: { usage: { weekly_limit_default: 0.7 } },
      explicitRaise: true,
    });
    expect(raised.ok).toBe(true);
  });

  it('refuses effort above medium instead of clamping it', () => {
    const result = saveConfigPatch(file, { changes: { roles: { worker: { effort: 'high' } } } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatchObject({ path: 'roles.worker.effort', kind: 'guardrail' });
  });

  it('refuses a malformed patch and a broken file', () => {
    expect(saveConfigPatch(file, { changes: [] as unknown as Record<string, unknown> }).ok).toBe(false);
    const polluted = saveConfigPatch(file, JSON.parse('{"changes":{"__proto__":{"x":1}}}'));
    expect(polluted.ok).toBe(false);
    writeFileSync(file, 'a: [unclosed');
    expect(saveConfigPatch(file, { changes: {} }).ok).toBe(false);
  });
});

describe('publicConfig', () => {
  it('drops secret-looking keys and values but keeps token budgets', () => {
    const config = testConfig({
      caps: { daily_tokens_per_factory: { claude: 500000 } },
    });
    const dirty = {
      ...config,
      anthropic_api_key: 'sk-ant-abcdefghijkl',
      compression: { ...config.compression, auth_token: 'x' },
      tools: { ...config.tools, allowed_commands: ['test', 'sk-ant-abcdefghijkl'] },
    };
    const clean = publicConfig(dirty);
    const text = JSON.stringify(clean);
    expect(text).not.toContain('sk-ant');
    expect(text).not.toContain('api_key');
    expect(text).not.toContain('auth_token');
    expect(clean.caps?.daily_tokens_per_factory).toEqual({ claude: 500000 });
    expect(clean.claude_auth).toBe('subscription');
  });
});
