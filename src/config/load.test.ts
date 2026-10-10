import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { clampEffort, loadConfig } from './load.js';
import { testConfig } from './test-config.js';
import { lunchSettings } from '../lunch/index.js';

const DEFAULT_PATH = join(process.cwd(), 'genesis.config.yaml');

interface MutableAssignment {
  model: string;
  effort?: string;
  max_rounds?: number;
}

interface MutableConfig {
  roles: Record<string, MutableAssignment>;
  compression: { proxy: string };
  local?: { ollama?: string; laya?: Record<string, unknown> };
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
  caps?: {
    daily_tokens_per_factory?: Record<string, number>;
    max_concurrent_claude_sessions?: number;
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
    expect(config.roles.worker.model).toBe('sonnet');
    expect(config.roles.reviewer).toEqual({ model: 'sonnet', effort: 'medium' });
    expect(config.compression.proxy).toBe('http://127.0.0.1:8787');
    expect(config.escalation).toHaveLength(3);
    expect(config.escalation[2]).toBe('needs_you');
    expect(config.usage.weekly_limit_default).toBe(0.5);
    expect(config.context.compact_at).toBe(0.7);
  });

  it('ships with the output shaper off until the owner has trialled it', () => {
    const config = loadConfig(DEFAULT_PATH);
    expect(config.compression.outputShaper?.enabled).toBe(false);
    expect(config.compression.output_shaper).toBe(false);
  });

  it('reads scheduler.serialise_overlaps (true by default) and rejects a non-boolean', () => {
    const schedulerOf = (value: unknown) => writeVariant((cfg) => Object.assign(cfg, { scheduler: value }));

    expect(loadConfig(schedulerOf({ trigger: 'internal' })).scheduler?.serialise_overlaps).toBe(true);
    expect(loadConfig(schedulerOf({ trigger: 'internal', serialise_overlaps: false })).scheduler?.serialise_overlaps).toBe(false);
    expect(() => loadConfig(schedulerOf({ trigger: 'internal', serialise_overlaps: 'no' }))).toThrow(/serialise_overlaps/);
  });

  it('reads tools.prior_failure_excerpt_chars (absent by default) and rejects non-positive values', () => {
    const withChars = (value: number) =>
      writeVariant((cfg) => {
        const tools = (cfg as unknown as { tools: Record<string, unknown> }).tools;
        tools.prior_failure_excerpt_chars = value;
      });
    expect(loadConfig(DEFAULT_PATH).tools.prior_failure_excerpt_chars).toBeUndefined();
    expect(loadConfig(withChars(300)).tools.prior_failure_excerpt_chars).toBe(300);
    expect(() => loadConfig(withChars(0))).toThrow(/prior_failure_excerpt_chars/);
  });

  it('reads board.claim_timeout_minutes (15 when the board block is empty) and rejects non-positive values', () => {
    const boardOf = (value: unknown) => writeVariant((cfg) => Object.assign(cfg, { board: value }));
    expect(loadConfig(DEFAULT_PATH).board).toBeUndefined();
    expect(loadConfig(boardOf({})).board?.claim_timeout_minutes).toBe(15);
    expect(loadConfig(boardOf({ claim_timeout_minutes: 5 })).board?.claim_timeout_minutes).toBe(5);
    expect(() => loadConfig(boardOf({ claim_timeout_minutes: 0 }))).toThrow();
  });

  it('reads board.archive_after_minutes (120 by default) and rejects non-positive values', () => {
    const boardOf = (value: unknown) => writeVariant((cfg) => Object.assign(cfg, { board: value }));
    expect(loadConfig(boardOf({})).board?.archive_after_minutes).toBe(120);
    expect(loadConfig(boardOf({ archive_after_minutes: 30 })).board?.archive_after_minutes).toBe(30);
    expect(() => loadConfig(boardOf({ archive_after_minutes: 0 }))).toThrow();
  });

  it('defaults compression.watchdog.failure_threshold to 3 and rejects an invalid value', () => {
    const watchdogOf = (value: unknown) =>
      writeVariant((cfg) => {
        (cfg as unknown as { compression: Record<string, unknown> }).compression.watchdog = value;
      });
    expect(loadConfig(DEFAULT_PATH).compression.watchdog).toBeUndefined();
    expect(loadConfig(watchdogOf({})).compression.watchdog?.failure_threshold).toBe(3);
    expect(() => loadConfig(watchdogOf({ failure_threshold: 0 }))).toThrow(/failure_threshold/);
  });

  it('keeps the output shaper off when neither key is given, and honours the old key', () => {
    const compressionOf = (cfg: unknown) => (cfg as { compression: Record<string, unknown> }).compression;
    const off = writeVariant((cfg) => {
      delete compressionOf(cfg).outputShaper;
    });
    expect(loadConfig(off).compression.outputShaper?.enabled).toBe(false);
    const legacy = writeVariant((cfg) => {
      delete compressionOf(cfg).outputShaper;
      compressionOf(cfg).output_shaper = true;
    });
    expect(loadConfig(legacy).compression.outputShaper?.enabled).toBe(true);
  });

  it('resolves the default path with no argument', () => {
    const config = loadConfig();
    expect(config.roles.worker.model).toBe('sonnet');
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

  it('ships the Ollama address, which testConfig() picks up', () => {
    expect(loadConfig(DEFAULT_PATH).local.ollama).toBe('http://127.0.0.1:11434');
    expect(testConfig().local.ollama).toBe('http://127.0.0.1:11434');
  });

  it('ships the Laya block, and a config without it still loads', () => {
    expect(loadConfig(DEFAULT_PATH).local.laya).toMatchObject({
      url: 'http://127.0.0.1:8792',
      authoritative: false,
      thresholds: { small_below: 0.33, large_at_or_above: 0.67, risk_at_or_above: 0.5 },
    });
    const without = writeVariant((cfg) => {
      delete cfg.local?.laya;
    });
    expect(loadConfig(without).local.laya).toBeUndefined();
  });

  it('Laya roles default to off, load when set, and reject a non-boolean', () => {
    expect(loadConfig(DEFAULT_PATH).local.laya?.roles).toEqual({ routing: false, pass_fail: false });
    const on = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, roles: { routing: true, pass_fail: false } } };
    });
    expect(loadConfig(on).local.laya?.roles).toEqual({ routing: true, pass_fail: false });
    const bad = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, roles: { routing: 'yes', pass_fail: false } } };
    });
    expect(() => loadConfig(bad)).toThrowError(/local\.laya\.roles\.routing/);
  });

  it('ceo.auto_approve is false or a list of categories, with a positive daily cap', () => {
    const ceoOf = (ceo: Record<string, unknown>): string =>
      writeVariant((cfg) => {
        const c = cfg as unknown as { ceo: Record<string, unknown> };
        c.ceo = { ...c.ceo, ...ceo };
      });
    expect(loadConfig(ceoOf({ auto_approve: false })).ceo?.auto_approve).toBe(false);
    const listed = loadConfig(ceoOf({ auto_approve: ['tests', 'docs'], auto_approve_max_per_day: 3 }));
    expect(listed.ceo?.auto_approve).toEqual(['tests', 'docs']);
    expect(listed.ceo?.auto_approve_max_per_day).toBe(3);
    expect(() => loadConfig(ceoOf({ auto_approve: true }))).toThrowError(/ceo\.auto_approve must be false or a list/);
    expect(() => loadConfig(ceoOf({ auto_approve: ['features'] }))).toThrowError(/ceo\.auto_approve/);
    expect(() => loadConfig(ceoOf({ auto_approve_max_per_day: 0 }))).toThrowError(/ceo\.auto_approve_max_per_day/);
  });

  it('Laya triage mode defaults to shadow, loads live, and rejects a bad mode or limit', () => {
    expect(loadConfig(DEFAULT_PATH).local.laya).toMatchObject({
      triage_mode: 'shadow',
      live_min_agreement: 0.9,
      live_min_samples: 50,
    });
    const withLaya = (extra: Record<string, unknown>) =>
      writeVariant((cfg) => {
        cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, ...extra } };
      });
    expect(loadConfig(withLaya({ triage_mode: 'live' })).local.laya?.triage_mode).toBe('live');
    expect(() => loadConfig(withLaya({ triage_mode: 'on' }))).toThrowError(/local\.laya\.triage_mode/);
    expect(() => loadConfig(withLaya({ live_min_agreement: 1.5 }))).toThrowError(/local\.laya\.live_min_agreement/);
    expect(() => loadConfig(withLaya({ live_min_samples: 0 }))).toThrowError(/local\.laya\.live_min_samples/);
  });

  it('Laya loads a model per decision type and rejects an empty one', () => {
    const withLaya = (extra: Record<string, unknown>) =>
      writeVariant((cfg) => {
        cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, ...extra } };
      });
    expect(loadConfig(withLaya({ models: { triage: 'gemma', routing: 'qwen' } })).local.laya?.models).toEqual({
      triage: 'gemma',
      routing: 'qwen',
    });
    expect(() => loadConfig(withLaya({ models: { routing: '' } }))).toThrowError(/local\.laya\.models\.routing/);
  });

  it('Laya loads per-decision time limits, leaves them unset when omitted, and rejects non-positive ones', () => {
    const withLaya = (extra: Record<string, unknown>) =>
      writeVariant((cfg) => {
        cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, ...extra } };
      });
    expect(loadConfig(withLaya({ decision_timeout_ms: { triage: 5000, pass_fail: 30000 } })).local.laya?.decision_timeout_ms).toEqual({
      triage: 5000,
      pass_fail: 30000,
    });
    expect(loadConfig(DEFAULT_PATH).local.laya?.decision_timeout_ms).toBeUndefined();
    expect(() => loadConfig(withLaya({ decision_timeout_ms: { routing: 0 } }))).toThrowError(/decision_timeout_ms\.routing/);
  });

  it('Laya ollama_keep_alive is optional, accepts durations and seconds, and rejects anything else', () => {
    const withLaya = (extra: Record<string, unknown>) =>
      writeVariant((cfg) => {
        cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, ...extra } };
      });
    expect(loadConfig(DEFAULT_PATH).local.laya?.ollama_keep_alive).toBeUndefined();
    for (const value of ['45m', 600, '-1']) {
      expect(loadConfig(withLaya({ ollama_keep_alive: value })).local.laya?.ollama_keep_alive).toBe(value);
    }
    for (const value of ['soon', '', true]) {
      expect(() => loadConfig(withLaya({ ollama_keep_alive: value }))).toThrowError(/local\.laya\.ollama_keep_alive must be a duration/);
    }
  });

  it('Laya drift watch defaults to a 5% sample, a window of 50 and 85% agreement, and rejects bad values', () => {
    expect(loadConfig(DEFAULT_PATH).local.laya).toMatchObject({
      live_sample_rate: 0.05,
      live_drift_window: 50,
      live_drift_min_agreement: 0.85,
    });
    const withLaya = (extra: Record<string, unknown>) =>
      writeVariant((cfg) => {
        cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, ...extra } };
      });
    expect(() => loadConfig(withLaya({ live_sample_rate: 1.5 }))).toThrowError(/local\.laya\.live_sample_rate/);
    expect(() => loadConfig(withLaya({ live_drift_window: 0 }))).toThrowError(/local\.laya\.live_drift_window/);
    expect(() => loadConfig(withLaya({ live_drift_min_agreement: -0.1 }))).toThrowError(
      /local\.laya\.live_drift_min_agreement/,
    );
  });

  it('rejects a Laya URL that is not http(s), an empty model, and a bad threshold', () => {
    const badUrl = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, url: 'localhost:8790' } };
    });
    expect(() => loadConfig(badUrl)).toThrowError(/local\.laya\.url/);

    const emptyModel = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, model: '' } };
    });
    expect(() => loadConfig(emptyModel)).toThrowError(/local\.laya\.model/);

    const badThreshold = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, thresholds: { ...(cfg.local?.laya?.thresholds as object), risk_at_or_above: 1.5 } } };
    });
    expect(() => loadConfig(badThreshold)).toThrowError(/risk_at_or_above/);

    const inverted = writeVariant((cfg) => {
      cfg.local = { ...cfg.local, laya: { ...cfg.local?.laya, thresholds: { small_below: 0.8, large_at_or_above: 0.4, risk_at_or_above: 0.5 } } };
    });
    expect(() => loadConfig(inverted)).toThrowError(/small_below/);
  });

  it('rejects a missing or non-URL local.ollama', () => {
    const missing = writeVariant((cfg) => {
      delete cfg.local;
    });
    expect(() => loadConfig(missing)).toThrowError(/local/);
    const bad = writeVariant((cfg) => {
      cfg.local = { ollama: 'localhost:11434' };
    });
    expect(() => loadConfig(bad)).toThrowError(/local\.ollama/);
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

  it('loads the optional qa role (sonnet, medium), clamps its effort, and loads without it', () => {
    expect(loadConfig(writeVariant(() => {})).roles.qa).toEqual({ model: 'sonnet', effort: 'medium' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clamped = loadConfig(
      writeVariant((cfg) => {
        cfg.roles.qa.effort = 'high';
      }),
    );
    expect(clamped.roles.qa?.effort).toBe('medium');
    expect(warn.mock.calls[0]?.[0]).toMatch(/roles\.qa\.effort/);
    expect(
      loadConfig(
        writeVariant((cfg) => {
          delete cfg.roles.qa;
        }),
      ).roles.qa,
    ).toBeUndefined();
  });

  it('loads the optional artist role (sonnet, medium), clamps its effort, and loads without it', () => {
    expect(loadConfig(writeVariant(() => {})).roles.artist).toEqual({ model: 'sonnet', effort: 'medium' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clamped = loadConfig(
      writeVariant((cfg) => {
        cfg.roles.artist.effort = 'high';
      }),
    );
    expect(clamped.roles.artist?.effort).toBe('medium');
    expect(
      loadConfig(
        writeVariant((cfg) => {
          delete cfg.roles.artist;
        }),
      ).roles.artist,
    ).toBeUndefined();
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

  it('regression: shipped config includes reviewer tier overrides (issue #25)', () => {
    // Verify that the actual genesis.config.yaml file defines reviewer overrides
    // for bronze and gold tiers, matching the plan's factory tiers table
    const config = loadConfig(DEFAULT_PATH);

    // Bronze: Sonnet 5.5 low
    expect(config.tiers.bronze.reviewer).toBeDefined();
    expect(config.tiers.bronze.reviewer?.model).toBe('sonnet');
    expect(config.tiers.bronze.reviewer?.effort).toBe('low');

    // Gold: Opus 5.5 medium
    expect(config.tiers.gold.reviewer).toBeDefined();
    expect(config.tiers.gold.reviewer?.model).toBe('opus');
    expect(config.tiers.gold.reviewer?.effort).toBe('medium');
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

  it('loads caps config when provided', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = {
        daily_tokens_per_factory: { claude: 1000000, opencode: 500000 },
        max_concurrent_claude_sessions: 5,
      };
    });
    const config = loadConfig(file);
    expect(config.caps?.daily_tokens_per_factory?.claude).toBe(1000000);
    expect(config.caps?.daily_tokens_per_factory?.opencode).toBe(500000);
    expect(config.caps?.max_concurrent_claude_sessions).toBe(5);
  });

  it('allows caps config to be omitted', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = undefined;
    });
    const config = loadConfig(file);
    expect(config.caps).toBeUndefined();
  });

  it('allows partial caps config (only daily_tokens_per_factory)', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { daily_tokens_per_factory: { claude: 1000000 } };
    });
    const config = loadConfig(file);
    expect(config.caps?.daily_tokens_per_factory?.claude).toBe(1000000);
    expect(config.caps?.max_concurrent_claude_sessions).toBeUndefined();
  });

  it('allows partial caps config (only max_concurrent_claude_sessions)', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { max_concurrent_claude_sessions: 10 };
    });
    const config = loadConfig(file);
    expect(config.caps?.daily_tokens_per_factory).toBeUndefined();
    expect(config.caps?.max_concurrent_claude_sessions).toBe(10);
  });

  it('rejects negative max_concurrent_claude_sessions', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { max_concurrent_claude_sessions: -1 };
    });
    expect(() => loadConfig(file)).toThrowError(/caps\.max_concurrent_claude_sessions/);
  });

  it('rejects zero max_concurrent_claude_sessions', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { max_concurrent_claude_sessions: 0 };
    });
    expect(() => loadConfig(file)).toThrowError(/caps\.max_concurrent_claude_sessions/);
  });

  it('rejects non-integer max_concurrent_claude_sessions', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { max_concurrent_claude_sessions: 5.5 };
    });
    expect(() => loadConfig(file)).toThrowError(/caps\.max_concurrent_claude_sessions/);
  });

  it('rejects negative daily token budget', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { daily_tokens_per_factory: { claude: -1000 } };
    });
    expect(() => loadConfig(file)).toThrowError(/caps/);
  });

  it('rejects zero daily token budget', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { daily_tokens_per_factory: { claude: 0 } };
    });
    expect(() => loadConfig(file)).toThrowError(/caps/);
  });

  it('rejects empty daily_tokens_per_factory keys', () => {
    const file = writeVariant((cfg) => {
      cfg.caps = { daily_tokens_per_factory: { '': 1000000 } };
    });
    expect(() => loadConfig(file)).toThrowError(/caps/);
  });
});

describe('chief_engineer config', () => {
  const base = {
    backstop_minutes: 30,
    silent_agent_minutes: 15,
    no_merge_minutes: 120,
    daily_token_cap: 1000,
  };
  const withCe = (ce: Record<string, number>) =>
    writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).chief_engineer = ce;
    });

  it('loads the chief_engineer role and settings', () => {
    const config = loadConfig(DEFAULT_PATH);
    expect(config.roles.chief_engineer).toEqual({ model: 'opus', effort: 'medium' });
    expect(config.chief_engineer).toEqual({ ...base, daily_token_cap: 400000 });
  });

  it('rejects an unknown chief_engineer key instead of ignoring the typo', () => {
    expect(() => loadConfig(withCe({ ...base, silent_agent_minute: 5 }))).toThrowError(/silent_agent_minute/);
  });

  it('rejects a non-positive chief_engineer value', () => {
    expect(() => loadConfig(withCe({ ...base, backstop_minutes: 0 }))).toThrowError(/backstop_minutes/);
  });
});

describe('flight.snapshot_keep config', () => {
  const withKeep = (keep: number) =>
    writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).flight = {
        minutes: 30,
        remote: 'origin',
        branch: 'main',
        verify_command: 'verify',
        snapshot_keep: keep,
      };
    });

  it('accepts a positive snapshot_keep', () => {
    expect(loadConfig(withKeep(12)).flight?.snapshot_keep).toBe(12);
  });

  it('rejects 0', () => {
    expect(() => loadConfig(withKeep(0))).toThrowError('snapshot_keep');
  });
});

describe('review.limit_minutes config', () => {
  const withLimit = (limit: number) =>
    writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).review = { limit_minutes: limit };
    });

  it('reads a positive limit', () => {
    expect(loadConfig(withLimit(90)).review?.limit_minutes).toBe(90);
  });

  it('leaves the limit unset when absent (the check applies its default)', () => {
    expect(loadConfig(DEFAULT_PATH).review?.limit_minutes).toBeUndefined();
  });

  it('rejects 0', () => {
    expect(() => loadConfig(withLimit(0))).toThrowError('review.limit_minutes');
  });
});

describe('planner config', () => {
  const withPlanner = (planner: Record<string, number>) =>
    writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).planner = planner;
    });

  it('loads planner.max_turns and keeps plan_review as it was', () => {
    const config = loadConfig(DEFAULT_PATH);
    expect(config.planner).toEqual({ max_turns: 30 });
    expect(config.plan_review).toEqual({ enabled: true, max_rounds: 2 });
  });

  it('rejects a zero or non-integer planner.max_turns, naming the key', () => {
    expect(() => loadConfig(withPlanner({ max_turns: 0 }))).toThrowError(/planner\.max_turns/);
    expect(() => loadConfig(withPlanner({ max_turns: 2.5 }))).toThrowError(/planner\.max_turns/);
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

describe('claude_auth', () => {
  it('defaults to subscription when omitted', () => {
    const file = writeVariant((cfg) => {
      delete (cfg as unknown as Record<string, unknown>).claude_auth;
    });
    expect(loadConfig(file).claude_auth).toBe('subscription');
  });

  it('accepts api_key', () => {
    const file = writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).claude_auth = 'api_key';
    });
    expect(loadConfig(file).claude_auth).toBe('api_key');
  });

  it('rejects other values', () => {
    const file = writeVariant((cfg) => {
      (cfg as unknown as Record<string, unknown>).claude_auth = 'token';
    });
    expect(() => loadConfig(file)).toThrow(/claude_auth/);
  });
});

describe('audit config', () => {
  it('loads the auditor and performance_reviewer roles, clamps their effort, and loads without the audit block', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const shipped = loadConfig(DEFAULT_PATH);
    expect(shipped.roles.auditor?.model).toBe('haiku');
    expect(shipped.roles.performance_reviewer?.model).toBe('sonnet');
    expect(shipped.audit?.interval_minutes).toBe(120);

    const clamped = loadConfig(
      writeVariant((cfg) => {
        cfg.roles.performance_reviewer.effort = 'high';
      }),
    );
    expect(clamped.roles.performance_reviewer?.effort).toBe('medium');

    const without = loadConfig(
      writeVariant((cfg) => {
        delete (cfg as unknown as { audit?: unknown }).audit;
      }),
    );
    expect(without.audit).toBeUndefined();
    warn.mockRestore();
  });
});

describe('lunch config', () => {
  const lunchOf = (lunch: Record<string, unknown>): string =>
    writeVariant((cfg) => {
      (cfg as unknown as { lunch: Record<string, unknown> }).lunch = lunch;
    });

  it('loads the shipped values, and an omitted block gives the defaults', () => {
    expect(loadConfig(DEFAULT_PATH).lunch).toEqual({
      max_wait_minutes: 180,
      min_gap_minutes: 120,
      max_drain_minutes: 45,
      max_running: 1,
      warn_wait_hours: 6,
    });
    const without = writeVariant((cfg) => {
      delete (cfg as unknown as { lunch?: unknown }).lunch;
    });
    const config = loadConfig(without);
    expect(config.lunch).toBeUndefined();
    expect(lunchSettings(config)).toEqual({
      max_wait_minutes: 180,
      min_gap_minutes: 120,
      max_drain_minutes: 45,
      max_running: 1,
      warn_wait_hours: 6,
    });
    expect(lunchSettings(loadConfig(lunchOf({ min_gap_minutes: 5 })))).toEqual({
      max_wait_minutes: 180,
      min_gap_minutes: 5,
      max_drain_minutes: 45,
      max_running: 1,
      warn_wait_hours: 6,
    });
  });

  it('rejects an unknown key and values that are not positive integers', () => {
    expect(() => loadConfig(lunchOf({ max_wiat_minutes: 5 }))).toThrowError(/lunch/);
    for (const key of ['max_wait_minutes', 'min_gap_minutes', 'max_drain_minutes']) {
      for (const bad of [0, -1, 1.5, '30']) {
        expect(() => loadConfig(lunchOf({ [key]: bad }))).toThrowError(new RegExp(`lunch\\.${key}`));
      }
    }
    for (const bad of [-1, 1.5, '1']) {
      expect(() => loadConfig(lunchOf({ max_running: bad }))).toThrowError(/max_running/);
    }
    expect(lunchSettings(loadConfig(lunchOf({ max_running: 0 }))).max_running).toBe(0);
  });

  it('reads warn_wait_hours and rejects a non-positive value', () => {
    expect(lunchSettings(loadConfig(lunchOf({ warn_wait_hours: 2.5 }))).warn_wait_hours).toBe(2.5);
    for (const bad of [0, -1, '6']) {
      expect(() => loadConfig(lunchOf({ warn_wait_hours: bad }))).toThrowError(/lunch\.warn_wait_hours/);
    }
  });
});
