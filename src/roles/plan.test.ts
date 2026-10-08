import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { GitHubIssue } from '../github/types.js';
import type { RoleAssignment } from '../config/types.js';
import { planBrief, planIssue } from './plan.js';

const issue: GitHubIssue = {
  number: 7,
  title: 'Add a status page',
  body: '## Acceptance criteria\n- GET /status returns 200',
  labels: [],
  state: 'open',
};
const writer: RoleAssignment = { model: 'haiku' };
const plan = (text: string) => createFakeResponse({ text });
const verdict = (v: 'approve' | 'reject', notes: string[] = []) =>
  createFakeResponse({ text: JSON.stringify({ verdict: v, notes }) });
const userText = (provider: FakeProvider, i: number): string =>
  provider.requests[i]?.messages?.find((m) => m.role === 'user')?.content ?? '';

describe('planIssue', () => {
  it('stops at the first approved plan, written by the worker model and reviewed by plan_reviewer', async () => {
    const provider = new FakeProvider([plan('1. Files: src/status.ts'), verdict('approve')]);
    const config = testConfig();

    const result = await planIssue({ issue, provider, config, writer, files: ['src/server.ts'] });

    expect(result).toMatchObject({ approved: true, plan: '1. Files: src/status.ts' });
    expect(provider.requests[0]?.model).toBe('haiku');
    expect(userText(provider, 0)).toContain('src/server.ts');
    expect(provider.requests[1]?.model).toBe((config.roles.plan_reviewer ?? config.roles.reviewer).model);
    expect(userText(provider, 1)).toContain('GET /status returns 200');
  });

  it('reports each step as it starts, writing then reviewing, every round', async () => {
    const provider = new FakeProvider([plan('one'), verdict('reject', ['Name the test']), plan('two'), verdict('approve')]);
    const stages: string[] = [];

    await planIssue({ issue, provider, config: testConfig(), writer, onStage: async (stage) => void stages.push(stage) });

    expect(stages).toEqual(['writing', 'reviewing', 'writing', 'reviewing']);
  });

  it('sends the reviewer notes back and approves the second plan', async () => {
    const provider = new FakeProvider([
      plan('plan one'),
      verdict('reject', ['No test for GET /status']),
      plan('plan two'),
      verdict('approve'),
    ]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 2 });

    expect(result.approved).toBe(true);
    expect(result.plan).toBe('plan two');
    expect(result.rounds).toHaveLength(2);
    expect(userText(provider, 2)).toContain('No test for GET /status');
  });

  it('goes ahead with the notes when the last plan is still rejected', async () => {
    const provider = new FakeProvider([plan('a'), verdict('reject', ['x']), plan('b'), verdict('reject', ['still no test'])]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 2 });

    expect(result).toMatchObject({ approved: false, plan: 'b', notes: ['still no test'] });
    expect(planBrief(result)).toContain('still no test');
    expect(planBrief(result)).toContain('did not approve');
  });

  it('writes the plan in the read-only session when one is given, telling it to open the code', async () => {
    const provider = new FakeProvider([verdict('approve')]);
    const write = vi.fn(async () => '  grounded plan  ');

    const result = await planIssue({ issue, provider, config: testConfig(), writer, write });

    expect(result.plan).toBe('grounded plan');
    expect(write).toHaveBeenCalledWith(expect.stringContaining('Open the files you need first'), expect.stringContaining('GET /status'));
    expect(provider.requests).toHaveLength(1); // only the review used the provider
  });

  it('counts a malformed review as a rejection', async () => {
    const provider = new FakeProvider([plan('a'), createFakeResponse({ text: 'looks fine to me' })]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 1 });

    expect(result.approved).toBe(false);
    expect(result.notes[0]).toContain('malformed');
  });
});
