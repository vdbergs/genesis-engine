/** Tests for the gate on switching triage to live: rate and sample limits, boundaries, the no-data cases and the rows it reads. */

import { describe, expect, it } from 'vitest';
import { buildLayaReport } from '../commands/laya.js';
import { checkLiveGate, gateRows } from './live-gate.js';
import type { ShadowRow } from './shadow.js';

const limits = { min_agreement: 0.9, min_samples: 50 };

function rows(samples: number, agreed: number): ShadowRow[] {
  return Array.from({ length: samples }, (_, i) => ({
    ticketId: i + 1,
    layaSize: 'small' as const,
    layaRisky: false,
    layaLatencyMs: 10,
    cloudSize: 'small' as const,
    cloudRisky: false,
    cloudLatencyMs: 10,
    cloudStatus: 'answered' as const,
    agreed: i < agreed,
  }));
}

const gate = (samples: number, agreed: number) => checkLiveGate(buildLayaReport(rows(samples, agreed)), limits);

describe('checkLiveGate', () => {
  it('fails below the agreement threshold and names the rate and the threshold', () => {
    const result = gate(100, 80);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('80.0%');
    expect(!result.ok && result.message).toContain('90.0%');
  });

  it('fails with too few samples even at 100% agreement, and names the minimum', () => {
    const result = gate(10, 10);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/10 samples.*50/);
  });

  it('passes at exactly the minimum samples and exactly the threshold', () => {
    expect(gate(50, 45)).toEqual({ ok: true });
  });

  it('fails one sample short of the minimum, and a rate just under the threshold', () => {
    expect(gate(49, 49).ok).toBe(false);
    expect(gate(50, 44).ok).toBe(false);
  });

  it('fails clearly, without throwing, when there are no triage rows', () => {
    const result = checkLiveGate(buildLayaReport([]), limits);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/no triage samples/);

    const noKind = { ...buildLayaReport([]), kinds: {} } as unknown as Parameters<typeof checkLiveGate>[0];
    expect(checkLiveGate(noKind, limits).ok).toBe(false);
  });
});

describe('gateRows', () => {
  it('keeps shadow-mode rows and drops live samples, so drift neither blocks nor props up going live', () => {
    const shadow = rows(50, 45);
    const samples = rows(50, 0).map((row) => ({ ...row, source: 'live-sample' as const }));
    expect(checkLiveGate(buildLayaReport(gateRows([...shadow, ...samples])), limits)).toEqual({ ok: true });

    const healthySamples = rows(50, 50).map((row) => ({ ...row, source: 'live-sample' as const }));
    expect(checkLiveGate(buildLayaReport(gateRows([...rows(10, 10), ...healthySamples])), limits).ok).toBe(false);
  });
});
