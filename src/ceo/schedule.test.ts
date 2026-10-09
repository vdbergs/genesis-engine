import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { FakeGitHub } from '../github/fake.js';
import { ProposalStore, type PlanContext, type QueueInfo } from './index.js';
import { createCeoSchedule } from './schedule.js';

const context: PlanContext = {
  roadmap: 'ROADMAP: ship the visual factory',
  openIssueTitles: [],
  mergedPrTitles: [],
  needsYou: [],
};

const proposal = {
  title: 'Add a status page',
  why: 'Owners need status.',
  build: ['Add route'],
  acceptance: ['Route returns 200'],
  ownerChecks: [],
  dependsOn: [],
  labels: ['size:small'],
};

describe('CeoSchedule while draining', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-drain-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('plans nothing while draining, and plans again once the drain is cancelled', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const logs: string[] = [];
    const queue: QueueInfo = { availableCount: 0, pendingProposalCount: 0 };
    const getState = vi.fn(async () => ({ queue, context }));
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([proposal]) })]);
    const complete = vi.spyOn(provider, 'complete');
    let draining = true;

    const schedule = createCeoSchedule({
      getState,
      provider,
      config: testConfig(),
      github: new FakeGitHub(),
      store,
      notifier: { send: vi.fn() },
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
      isDraining: () => draining,
    });

    await schedule.wake();
    await schedule.wake();
    expect(getState).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(store.list()).toHaveLength(0);
    expect(logs.filter((l) => l.includes('draining'))).toHaveLength(1);

    draining = false;
    await schedule.wake();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(store.list()).toHaveLength(1);
  });
});
