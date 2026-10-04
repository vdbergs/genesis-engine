/**
 * Config editing for the manager's console.
 *
 * `genesis serve` exposes the config over `GET/PUT /api/config`. A save is a
 * patch applied to the YAML document (so comments and keys the loader does not
 * model survive), validated with the same loader and guardrails as startup,
 * and written atomically: temp file, `.bak` of the previous version, rename.
 */

import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { isMap, parseDocument, type Document } from 'yaml';
import { ConfigError, validateConfig, type ConfigIssue } from './load.js';
import { checkGuardrails } from './guardrails.js';
import type { ConfigFieldError, ConfigSaveRequest, ConfigSaveResult } from './api-types.js';
import type { GenesisConfig } from './types.js';

/** Sections the running server picks up on save; every other section needs a restart. */
export const HOT_RELOAD_SECTIONS: readonly string[] = ['roles', 'escalation', 'tiers', 'factories', 'usage'];

/** Largest request body the config endpoint reads. */
export const MAX_CONFIG_BODY_BYTES = 256 * 1024;

const SECRET_KEY = /(api[_-]?key|secret|password|passwd|credential|private[_-]?key|auth[_-]?token|access[_-]?token|bearer)/i;
const SECRET_VALUE = /^(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[a-z]-[A-Za-z0-9-]{8,})/;

/** A copy of the config that is safe to send to the browser: secret-looking keys and values removed. */
export function publicConfig(config: GenesisConfig): GenesisConfig {
  const scrub = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scrub);
    if (typeof value === 'object' && value !== null) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        if (SECRET_KEY.test(key)) continue;
        out[key] = scrub(inner);
      }
      return out;
    }
    if (typeof value === 'string' && SECRET_VALUE.test(value)) return '[redacted]';
    return value;
  };
  return scrub(config) as GenesisConfig;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Apply a patch to the YAML document in place. Throws ConfigError on a malformed patch. */
function applyPatch(doc: Document, patch: Record<string, unknown>, at: string[] = []): void {
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ConfigError(`${[...at, key].join('.')}: key not allowed`, [
        { path: [...at, key].join('.'), message: 'key not allowed' },
      ]);
    }
    const path = [...at, key];
    if (value === null) {
      doc.deleteIn(path);
    } else if (isPlainObject(value) && isMap(doc.getIn(path, true))) {
      applyPatch(doc, value, path);
    } else {
      doc.setIn(path, doc.createNode(value));
    }
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function fromIssues(issues: ConfigIssue[], fallback: string): ConfigFieldError[] {
  if (issues.length === 0) return [{ path: '', message: fallback, kind: 'validation' }];
  return issues.map((issue) => ({ path: issue.path, message: issue.message, kind: 'validation' }));
}

/**
 * Validate and write a config patch.
 *
 * Reads `path`, applies `request.changes`, runs the loader's validation and
 * the guardrails, and only then writes. Nothing touches the file unless the
 * whole result is valid.
 */
export function saveConfigPatch(path: string, request: ConfigSaveRequest): ConfigSaveResult {
  if (!isPlainObject(request.changes)) {
    return { ok: false, errors: [{ path: 'changes', message: 'must be an object', kind: 'validation' }] };
  }

  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [{ path: '', message: `cannot read the config file: ${detail}`, kind: 'validation' }] };
  }
  const doc = parseDocument(raw);
  if (doc.errors.length > 0) {
    return { ok: false, errors: [{ path: '', message: `config file is not valid YAML: ${doc.errors[0]!.message}`, kind: 'validation' }] };
  }
  const before = doc.toJS() as Record<string, unknown>;

  try {
    applyPatch(doc, request.changes);
  } catch (error) {
    if (error instanceof ConfigError) return { ok: false, errors: fromIssues(error.issues, error.message) };
    throw error;
  }
  const candidate = doc.toJS() as Record<string, unknown>;

  const errors: ConfigFieldError[] = checkGuardrails(candidate, { explicitRaise: request.explicitRaise }).map(
    (v) => ({ path: v.path, message: v.message, kind: 'guardrail' }),
  );
  let config: GenesisConfig | undefined;
  try {
    config = validateConfig(candidate, basename(path));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    for (const issue of fromIssues(error.issues, error.message)) {
      // A guardrail's reason is clearer than the schema's complaint about the same field.
      if (!errors.some((e) => e.path === issue.path)) errors.push(issue);
    }
  }
  if (errors.length > 0 || !config) return { ok: false, errors };

  // Atomic write: temp file beside the target, keep the old file as .bak, rename into place.
  const tmp = join(dirname(path), `${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, doc.toString(), 'utf8');
    if (existsSync(path)) copyFileSync(path, `${path}.bak`);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }

  const changed = [...new Set([...Object.keys(before), ...Object.keys(candidate)])].filter(
    (section) => !sameValue(before[section], candidate[section]),
  );
  return {
    ok: true,
    config,
    changed,
    applied: changed.filter((s) => HOT_RELOAD_SECTIONS.includes(s)),
    restartRequired: changed.filter((s) => !HOT_RELOAD_SECTIONS.includes(s)),
  };
}
