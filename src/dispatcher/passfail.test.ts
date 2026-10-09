/** Live pass/fail: Laya decides, drift flips only pass/fail back to shadow, and every live decision is logged. */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { LayaConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import type { LayaDecisionRecord } from './laya-log.js';
import { checkPassFail } from './passfail.js';
import { LiveModeGuard, type LiveDecisions } from './spot-check.js';

const issue = { number: 1, title: 'Fix it', body: 'Please', labels: [] } as unknown as GitHubIssue;
const settings = { url: 'http://127.0.0.1:8790', model: 'laya-1', authoritative: false } as LayaConfig;
const input = { issue, diff: 'diff --git a/x b/x', testOutput: 'all passed' };
const passing: LayaDecider = { decide: async () => ({ kind: 'noul', probability: 0.9 }) };

describe('checkPassFail, live', () => {
  it('takes the verdict from Laya, not the cloud model, and logs model and spot-check', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const cloud = vi.fn(async () => 'fail');
    const live: LiveDecisions = {
      cloud,
      spotCheck: { sample: async () => ({ sampled: false, drifted: false }) },
      guard: new LiveModeGuard(),
    };
    const result = await checkPassFail(input, { decider: passing, settings, log, live });
    expect(result).toMatchObject({ verdict: 'pass', decidedBy: 'laya', fallback: false });
    expect(cloud).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'pass_fail', model: 'laya-1', spotChecked: false, mode: 'live' }),
    );
  });

  it('falls back to the cloud verdict when Laya is unreachable', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const down: LayaDecider = { decide: async () => { throw new ProviderError('ProviderError', 'ECONNREFUSED'); } };
    const live: LiveDecisions = {
      cloud: async () => 'fail',
      spotCheck: { sample: async () => ({ sampled: false, drifted: false }) },
      guard: new LiveModeGuard(),
    };
    const result = await checkPassFail(input, { decider: down, settings, log, live });
    expect(result).toMatchObject({ verdict: 'fail', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: true, mode: 'live' }));
  });

  it('records invalid_output and falls back to the cloud verdict when Laya answers the wrong kind', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const live: LiveDecisions = {
      cloud: async () => 'fail',
      spotCheck: { sample: async () => ({ sampled: false, drifted: false }) },
      guard: new LiveModeGuard(),
    };
    const wrong: LayaDecider = { decide: async () => ({ kind: 'score', score: 0.5, probability: 0.5 }) };
    const result = await checkPassFail(input, { decider: wrong, settings, log, live });
    expect(result).toMatchObject({ verdict: 'fail', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: true, fallbackReason: 'invalid_output' }));
  });

  it('records spot_check_drift when a spot check drops pass/fail back to shadow', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const live: LiveDecisions = {
      cloud: async () => 'fail',
      spotCheck: { sample: async () => ({ sampled: true, drifted: true }) },
      guard: new LiveModeGuard(),
    };
    await checkPassFail(input, { decider: passing, settings, log, live });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: false, fallbackReason: 'spot_check_drift' }));
  });

  it('puts pass/fail back in shadow on drift and leaves routing live', async () => {
    const configPath = join(mkdtempSync(join(tmpdir(), 'passfail-drift-')), 'genesis.config.yaml');
    writeFileSync(configPath, readFileSync(join(process.cwd(), 'genesis.config.yaml'), 'utf8'));
    const guard = new LiveModeGuard(configPath);
    // Both kinds are live in the saved config; only pass/fail drifts.
    const { saveConfigPatch } = await import('../config/index.js');
    saveConfigPatch(configPath, { changes: { local: { laya: { routing_mode: 'live', passfail_mode: 'live' } } } });
    const live: LiveDecisions = {
      cloud: async () => 'fail',
      spotCheck: { sample: async () => ({ sampled: true, drifted: true }) },
      guard,
    };

    await checkPassFail(input, { decider: passing, settings, live });

    expect(guard.isShadowed('pass_fail')).toBe(true);
    expect(guard.isShadowed('routing')).toBe(false);
    const saved = readFileSync(configPath, 'utf8');
    expect(saved).toMatch(/passfail_mode: shadow/);
    expect(saved).toMatch(/routing_mode: live/);
  });
});
