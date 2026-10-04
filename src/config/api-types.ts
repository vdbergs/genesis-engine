/**
 * Wire types for `GET/PUT /api/config`, shared by the server and the client.
 * Types only, so the browser bundle can import them without Node modules.
 */

import type { GenesisConfig } from './types.js';

/** Response of `GET /api/config`. */
export interface ConfigPayload {
  /** The active config, secrets removed. */
  config: GenesisConfig;
  /** Sections the running server applies on save; every other section needs a restart. */
  hotReload: string[];
  /** The plan's fixed values the console explains guardrails with. */
  plan: { weeklyLimit: number; fiveHourPause: number; maxWeeklyLimit: number };
}

/** A save request: a deep patch over the config document. `null` removes a key; arrays replace. */
export interface ConfigSaveRequest {
  changes: Record<string, unknown>;
  /** The owner explicitly raised the weekly limit or 5-hour pause above the plan's values. */
  explicitRaise?: boolean;
}

export interface ConfigFieldError {
  path: string;
  message: string;
  /** `guardrail` = refused by a hard rule of the plan; `validation` = the loader's schema. */
  kind: 'guardrail' | 'validation';
}

export type ConfigSaveResult =
  | {
      ok: true;
      config: GenesisConfig;
      /** Top-level sections whose value changed. */
      changed: string[];
      /** Changed sections the running server already applied. */
      applied: string[];
      /** Changed sections that only take effect after a restart. */
      restartRequired: string[];
    }
  | { ok: false; errors: ConfigFieldError[] };
