/**
 * Config for tests: the shipped genesis.config.yaml, loaded and validated once,
 * with optional top-level overrides.
 *
 * Use this instead of hand-writing a GenesisConfig in a test. Every required
 * config field has to be in the shipped file (the loader rejects it otherwise),
 * so tests built on it never go stale when a new field is added.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './load.js';
import type { GenesisConfig } from './types.js';

const SHIPPED_CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'genesis.config.yaml');

let shipped: GenesisConfig | undefined;

/** A fresh copy of the shipped config, with `overrides` replacing whole top-level sections. */
export function testConfig(overrides: Partial<GenesisConfig> = {}): GenesisConfig {
  shipped ??= loadConfig(SHIPPED_CONFIG);
  return { ...structuredClone(shipped), ...overrides };
}
