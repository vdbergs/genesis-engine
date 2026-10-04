import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { clampEffort, loadConfig } from './load.js';

const DEFAULT_PATH = join(process.cwd(), 'genesis.config.yaml');

interface MutableAssignment {
  model: string;
  effort?: string;
  max_rounds?: number;
}

interface MutableConfig {
  roles: Record<string, MutableAssignment>;
  compression: { proxy: string };
  usage: { weekly_alerts: number[] };
  escalation: Array<MutableAssignment | string>;
  context: { compact_at: number };
  dispatcher?: {
    classifier: string;
    rules?: {
      risk_keywords: string[];
      risk_labels: string[];
      small_keywords: string[];
    };
  };
}

/** Write a temp config derived from the default file with one mutation. */
function writeVariant(mut: (cfg: MutableConfig) => void): string {
  const text = readFileSync(DEFAULT_PATH, 'utf8');
  const cfg = parseYaml(text) as MutableConfig;
  mut(cfg);
  const dir = mkdtempSync(join(tmpdir(), 'genesis-config-test-'));
  const file = join(dir, 'genesis.config.yaml');
  writeFileSync(file, stringifyYaml(cfg));
  return file;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('loadConfig', () => {
  it('loads the default config into a typed object', () => {
    const config = loadConfig(DEFAULT_PATH);
    expect(config.limits.claude_max_effort).toBe('medium');
    expect(config.roles.worker.model).toBe('muse');
    expect(config.roles.reviewer).toEqual({ model: 'sonnet', effort: 'medium' });
    expect(config.compression.proxy).toBe('http://127.0.0.1:8787');
    expect(config.escalation).toHaveLength(4);
    expect(config.escalation[3]).toBe('needs_you');
    expect(config.usage.weekly_limit_default).toBe(0.5);
    expect(config.context.compact_at).toBe(0.7);
  });

  it('resolves the default path with no argument', () => {
    const config = loadConfig();
    expect(config.roles.worker.model).toBe('muse');
  });

  it('rejects a role model that is not a key in models', () => {
    const file = writeVariant((cfg) => {
      cfg.roles.reviewer.model = 'ghost';
    });
    expect(() => loadConfig(file)).toThrowError(/roles\.reviewer\.model/);
  });

  it('rejects an escalation model that is not a key in models', () => {
    const file = writeVariant((cfg) => {
      cfg.escalation[0] = { model: 'ghost', effort: 'medium', max_rounds: 3 };
    });
    expect(() => loadConfig(file)).toThrowError(/escalation\.0\.model/);
  });

  it('rejects a non-loopback proxy', () => {
    const file = writeVariant((cfg) => {
      cfg.compression.proxy = 'https://example.com:8787';
    });
    expect(() => loadConfig(file)).toThrowError(/compression\.proxy/);
  });

  it('rejects out-of-order usage thresholds', () => {
    const file = writeVariant((cfg) => {
      cfg.usage.weekly_alerts = [0.45, 0.3];
    });
    expect(() => loadConfig(file)).toThrowError(/usage\.weekly_alerts/);
  });

  it('rejects a compact_at outside 0..1', () => {
    const file = writeVariant((cfg) => {
      cfg.context.compact_at = 1.5;
    });
    expect(() => loadConfig(file)).toThrowError(/context\.compact_at/);
  });

  it('clamps effort high to medium with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = writeVariant((cfg) => {
      cfg.roles.reviewer.effort = 'high';
    });
    const config = loadConfig(file);
    expect(config.roles.reviewer.effort).toBe('medium');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/roles\.reviewer\.effort/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/medium/);
  });

  it('throws on a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genesis-config-test-'));
    expect(() => loadConfig(join(dir, 'does-not-exist.yaml'))).toThrowError(/not found/);
  });

  it('throws on invalid YAML', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genesis-config-test-'));
    const file = join(dir, 'genesis.config.yaml');
    writeFileSync(file, '{unclosed: [bracket\n');
    expect(() => loadConfig(file)).toThrowError(/Invalid YAML/);
  });

  it('honours the GENESIS_CONFIG env override', () => {
    const file = writeVariant((cfg) => {
      cfg.roles.worker.effort = 'low';
    });
    vi.stubEnv('GENESIS_CONFIG', file);
    const config = loadConfig();
    expect(config.roles.worker.effort).toBe('low');
  });

  it('requires dispatcher.rules when dispatcher.classifier=rules', () => {
    const file = writeVariant((cfg) => {
      // Remove rules when classifier is rules
      if (cfg.dispatcher) {
        cfg.dispatcher.classifier = 'rules';
        cfg.dispatcher.rules = undefined;
      }
    });
    expect(() => loadConfig(file)).toThrowError(/dispatcher\.classifier=rules requires dispatcher\.rules/);
  });

  it('allows dispatcher.classifier=rules with valid rules config', () => {
    const file = writeVariant((cfg) => {
      if (cfg.dispatcher) {
        cfg.dispatcher.classifier = 'rules';
        cfg.dispatcher.rules = {
          risk_keywords: ['auth', 'payment'],
          risk_labels: ['risk:auth'],
          small_keywords: ['typo'],
        };
      }
    });
    const config = loadConfig(file);
    expect(config.dispatcher.classifier).toBe('rules');
    expect(config.dispatcher.rules).toBeDefined();
    expect(config.dispatcher.rules?.risk_keywords).toContain('auth');
  });
});

describe('clampEffort', () => {
  it('passes efforts at or below the cap through', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(clampEffort('low', 'medium')).toBe('low');
    expect(clampEffort('medium', 'medium')).toBe('medium');
    expect(clampEffort(undefined, 'medium')).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('clamps high, xhigh and max to the cap with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const effort of ['high', 'xhigh', 'max']) {
      expect(clampEffort(effort, 'medium', 'roles.reviewer.effort')).toBe('medium');
    }
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
