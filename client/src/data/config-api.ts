import type {
  ConfigFieldError,
  ConfigPayload,
  ConfigSaveRequest,
  ConfigSaveResult,
} from '@config/api-types';
import {
  MAX_WEEKLY_LIMIT,
  PLAN_FIVE_HOUR_PAUSE,
  PLAN_WEEKLY_LIMIT,
  checkGuardrails,
} from '@config/guardrails';
import type { GenesisConfig } from '@config/types';
import { DEFAULT_SERVER, type ApiOptions } from './api';
import { fixtureConfig } from './config-fixture';

export type { ConfigPayload, ConfigSaveRequest, ConfigSaveResult, ConfigFieldError };

/** What the manager's console needs from a backend: the real server or the fake one. */
export interface ConfigApi {
  getConfig(): Promise<ConfigPayload>;
  /** Resolves with the server's verdict, including a refusal; rejects only if it cannot be reached. */
  saveConfig(request: ConfigSaveRequest): Promise<ConfigSaveResult>;
  /** Asks Genesis to finish its running tickets and restart (or, with `cancel`, to carry on). Absent in fakes. */
  requestDrain?(cancel?: boolean): Promise<void>;
}

/** Typed client for `GET/PUT /api/config` on `genesis serve`. */
export class ServerConfigApi implements ConfigApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async getConfig(): Promise<ConfigPayload> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/config`);
    if (!res.ok) throw new Error(`config failed: HTTP ${res.status}`);
    return (await res.json()) as ConfigPayload;
  }

  async requestDrain(cancel = false): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/drain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cancel ? { cancel: true } : {}),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `lunch break failed: HTTP ${res.status}`);
    }
  }

  async saveConfig(request: ConfigSaveRequest): Promise<ConfigSaveResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (res.status === 400) return (await res.json()) as ConfigSaveResult;
    if (!res.ok) {
      // Origin, size and server errors carry a plain message rather than field errors.
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      return {
        ok: false,
        errors: [
          {
            path: '',
            message: body?.error ?? `save failed: HTTP ${res.status}`,
            kind: 'validation',
          },
        ],
      };
    }
    return (await res.json()) as ConfigSaveResult;
  }
}

const STORAGE_KEY = 'genesis.fixture-config';

/** The slice of Storage the fake backend persists to (so tests can fake it). */
export interface ConfigStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep patch, `null` removes a key: the same rules as the server's YAML patch. */
function applyPatch(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === null) delete target[key];
    else if (isPlainObject(value) && isPlainObject(target[key])) applyPatch(target[key], value);
    else target[key] = structuredClone(value);
  }
}

const FRACTIONS: [string, string][] = [
  ['usage.weekly_limit_default', 'weekly limit'],
  ['usage.five_hour_pause', '5-hour pause'],
];

/**
 * A fake `genesis serve` config endpoint for fixture mode: same guardrails as
 * the server, a few of the loader's checks, and the result kept in storage so a
 * reload shows it, the way the real file would.
 */
export class FixtureConfigApi implements ConfigApi {
  private config: GenesisConfig;

  constructor(
    private readonly storage: ConfigStorage | null = null,
    base: GenesisConfig = fixtureConfig(),
  ) {
    this.config = this.restore() ?? base;
  }

  private restore(): GenesisConfig | null {
    try {
      const saved = this.storage?.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved) as GenesisConfig;
    } catch {
      // Unreadable storage or a corrupt entry: start from the fixture.
    }
    return null;
  }

  getConfig(): Promise<ConfigPayload> {
    return Promise.resolve({
      config: structuredClone(this.config),
      hotReload: ['roles', 'escalation', 'tiers', 'factories', 'usage'],
      plan: {
        weeklyLimit: PLAN_WEEKLY_LIMIT,
        fiveHourPause: PLAN_FIVE_HOUR_PAUSE,
        maxWeeklyLimit: MAX_WEEKLY_LIMIT,
      },
    });
  }

  saveConfig(request: ConfigSaveRequest): Promise<ConfigSaveResult> {
    const candidate = structuredClone(this.config) as unknown as Record<string, unknown>;
    applyPatch(candidate, request.changes);

    const errors: ConfigFieldError[] = checkGuardrails(candidate, {
      explicitRaise: request.explicitRaise === true,
    }).map((v) => ({ path: v.path, message: v.message, kind: 'guardrail' }));

    const models = Object.keys((candidate as unknown as GenesisConfig).models);
    const checkModel = (path: string, value: unknown): void => {
      if (
        typeof value === 'string' &&
        !models.includes(value) &&
        !errors.some((e) => e.path === path)
      )
        errors.push({
          path,
          message: `unknown model "${value}" (expected one of: ${[...models].sort().join(', ')})`,
          kind: 'validation',
        });
    };
    const cfg = candidate as unknown as GenesisConfig;
    for (const [role, a] of Object.entries(cfg.roles)) checkModel(`roles.${role}.model`, a.model);
    for (const [tier, t] of Object.entries(cfg.tiers)) {
      checkModel(`tiers.${tier}.critic.model`, t.critic.model);
      if (t.reviewer) checkModel(`tiers.${tier}.reviewer.model`, t.reviewer.model);
      if (t.max_rung !== undefined) checkModel(`tiers.${tier}.max_rung`, t.max_rung);
    }
    for (const [path, label] of FRACTIONS) {
      const value = (candidate.usage as Record<string, unknown>)[path.split('.')[1]!];
      // A guardrail's reason for the same field is clearer than the range check.
      if (errors.some((e) => e.path === path)) continue;
      if (typeof value !== 'number' || Number.isNaN(value)) {
        errors.push({ path, message: `${label} must be a number`, kind: 'validation' });
      } else if (value < 0 || value > 1) {
        errors.push({ path, message: `${label} must be between 0% and 100%`, kind: 'validation' });
      }
    }
    if (errors.length > 0) return Promise.resolve({ ok: false, errors });

    const changed = Object.keys(request.changes);
    this.config = candidate as unknown as GenesisConfig;
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.config));
    } catch {
      // Storage full or blocked: the change still holds for this page.
    }
    return Promise.resolve({
      ok: true,
      config: structuredClone(this.config),
      changed,
      applied: changed,
      restartRequired: [],
    });
  }
}
