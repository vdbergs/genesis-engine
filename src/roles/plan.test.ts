import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { GitHubIssue } from '../github/types.js';
import type { RoleAssignment } from '../config/types.js';
import {
  parsePlanVerdict,
  planBrief,
  planIssue,
  plannedFiles,
  plannedTestCommands,
  planStepCount,
  reviewPlan,
  untestedAcceptance,
  validatePlanShape,
  planReviewerPrompt,
  planReviewerSystem,
  writerSystemWithTools,
  type PlanResult,
} from './plan.js';

const issue: GitHubIssue = {
  number: 7,
  title: 'Add a status page',
  body: '## Acceptance criteria\n- GET /status returns 200',
  labels: [],
  state: 'open',
};
const writer: RoleAssignment = { model: 'haiku' };
const FILES = '\n1. Files: `src/x.ts`\n3. Tests:\n- `src/x.test.ts`: GET /status returns 200\n5. Acceptance:\n- it works';
const plan = (text: string) => createFakeResponse({ text: text + FILES });
const verdict = (v: 'approve' | 'reject', notes: string[] = [], followups?: string[]) =>
  createFakeResponse({ text: JSON.stringify({ verdict: v, notes, ...(followups && { followups }) }) });
const reply = (v: 'approve' | 'reject', notes: string[] = [], followups: string[] = []) =>
  JSON.stringify({ verdict: v, notes, followups });
const userText = (provider: FakeProvider, i: number): string =>
  provider.requests[i]?.messages?.find((m) => m.role === 'user')?.content ?? '';

describe('planner turn budget', () => {
  const systemFor = async (config: ReturnType<typeof testConfig>, withWrite = true) => {
    const provider = new FakeProvider([verdict('approve'), plan('p'), verdict('approve')]);
    const write = vi.fn(async () => 'the plan');
    await planIssue({ issue, provider, config, writer, write: withWrite ? write : undefined });
    return withWrite ? (write.mock.calls[0] as unknown as [string, string])[0] : (provider.requests[0]?.messages?.[0]?.content ?? '');
  };

  it('tells the planner its configured turn budget', async () => {
    const system = await systemFor(testConfig({ planner: { max_turns: 12 } }));
    expect(system).toContain('12 turns');
    expect(system).toContain('by turn 8');
    expect(system).toContain('last 2 turns');
  });

  it('rounds the two-thirds mark up', () => {
    expect(writerSystemWithTools(10)).toContain('by turn 7');
    expect(writerSystemWithTools(30)).toContain('by turn 20');
  });

  it('asks for a test command per acceptance criterion', () => {
    expect(writerSystemWithTools(10)).toContain('Run:');
    expect(writerSystemWithTools(10)).toContain('every acceptance criterion');
  });

  it('reads the test commands from the Tests section, deduped', () => {
    const plan =
      '1. Files: `src/a.ts`\n3. Tests:\n- A: Run: `npx vitest run src/a.test.ts`\n- B: Run: `npx vitest run src/a.test.ts`\n- C: Run: `npx vitest run src/b.test.ts`\n4. Out of scope: Run: `rm -rf x`';
    expect(plannedTestCommands(plan)).toEqual(['npx vitest run src/a.test.ts', 'npx vitest run src/b.test.ts']);
    expect(plannedTestCommands('1. Files: `src/a.ts`')).toEqual([]);
  });

  it('uses 30 turns when planner.max_turns is unset', async () => {
    const system = await systemFor(testConfig());
    expect(system).toContain('30 turns');
    expect(system).toContain('by turn 20');
  });

  it('has no budget line without a read-only session', async () => {
    const provider = new FakeProvider([plan('p'), verdict('approve')]);
    await planIssue({ issue, provider, config: testConfig(), writer });
    expect(provider.requests[0]?.messages?.[0]?.content).not.toContain('turns in total');
  });
});

describe('the Files requirement', () => {
  it('asks the writer for a Files list and tells the reviewer to reject a plan without one', () => {
    expect(writerSystemWithTools(10)).toContain('backticked repo path');
    expect(planReviewerSystem(false)).toContain('no Files section');
  });

  it('rejects a plan without a Files section without calling the model, and sends the note back to the writer', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: 'Just do it\n5. Acceptance:\n- ok' }),
      plan('fixed'),
      verdict('approve'),
    ]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer });

    expect(result).toMatchObject({ approved: true, plan: `fixed${FILES}` });
    expect(result.rounds[0]?.verdict.verdict).toBe('reject');
    expect(result.rounds[0]?.verdict.notes[0]).toContain('no Files section');
    expect(provider.requests).toHaveLength(3); // two plans and one review
    expect(userText(provider, 1)).toContain('no Files section');
  });
});

describe('planIssue', () => {
  it('stops at the first approved plan, written by the worker model and reviewed by plan_reviewer', async () => {
    const provider = new FakeProvider([plan('plan'), verdict('approve')]);
    const config = testConfig();

    const result = await planIssue({ issue, provider, config, writer, files: ['src/server.ts'] });

    expect(result).toMatchObject({ approved: true, plan: `plan${FILES}` });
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
    expect(result.plan).toBe(`plan two${FILES}`);
    expect(result.rounds).toHaveLength(2);
    expect(userText(provider, 2)).toContain('No test for GET /status');
  });

  it('goes ahead with the notes when the last plan is still rejected', async () => {
    const provider = new FakeProvider([plan('a'), verdict('reject', ['x']), plan('b'), verdict('reject', ['still no test'])]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 2 });

    expect(result).toMatchObject({ approved: false, plan: `b${FILES}`, notes: ['still no test'] });
    expect(planBrief(result)).toContain('still no test');
    expect(planBrief(result)).toContain('did not approve');
  });

  it('writes the plan in the read-only session when one is given, telling it to open the code', async () => {
    const provider = new FakeProvider([verdict('approve')]);
    const write = vi.fn(async () => `  grounded plan${FILES}  `);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, write });

    expect(result.plan).toBe(`grounded plan${FILES}`);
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

describe('plan reviewer with repo access', () => {
  it('reviews through the injected session reviewer, not the provider', async () => {
    const provider = new FakeProvider([plan('the plan')]);
    const review = vi.fn(async () => reply('approve'));

    const result = await planIssue({ issue, provider, config: testConfig(), writer, review });

    expect(result.approved).toBe(true);
    expect(provider.requests).toHaveLength(1); // only the writer
    const [system, prompt] = review.mock.calls[0] as unknown as [string, string];
    expect(system).toContain('read-only session');
    expect(system).toContain('open or search for them yourself');
    expect(system).toContain('never ask anyone to "confirm X exists"');
    expect(prompt).toContain('GET /status returns 200');
    expect(prompt).toContain('Plan:\nthe plan');
  });

  it('falls back to a single call when the session fails', async () => {
    const provider = new FakeProvider([plan('p'), verdict('approve')]);
    const review = vi.fn(async (): Promise<string> => {
      throw new Error('maximum number of turns');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await planIssue({ issue, provider, config: testConfig(), writer, review });

    expect(result.approved).toBe(true);
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1]?.messages?.[0]?.content).toContain('You cannot open files');
    warn.mockRestore();
  });

  it('on round 2 gives the reviewer its own earlier notes and plan, and tells it to stay consistent', async () => {
    const provider = new FakeProvider([plan('plan one'), plan('plan two')]);
    const review = vi
      .fn<(system: string, prompt: string) => Promise<string>>()
      .mockResolvedValueOnce(reply('reject', ['No test for GET /status'], ['Consider a 503 when the board is down']))
      .mockResolvedValueOnce(reply('approve'));

    await planIssue({ issue, provider, config: testConfig(), writer, review, maxRounds: 2 });

    expect(review.mock.calls[0]![1]).not.toContain('You reviewed an earlier plan');
    const second = review.mock.calls[1]![1];
    expect(second).toContain('You reviewed an earlier plan for this ticket and rejected it. That plan was:\nplan one');
    expect(second).toContain('Your blocking notes on it were:\n- No test for GET /status');
    expect(second).toContain('Consider a 503 when the board is down');
    expect(second).toContain('Check each of your earlier blocking notes: is it fixed or not?');
    expect(second).toContain('Do not contradict your earlier notes.');
    expect(second).toContain('Do not add new non-blocking points.');
    expect(second).toContain('Plan:\nplan two');
  });

  it('lists only blocking notes as must-address for the round-2 writer, followups as optional advice', async () => {
    const provider = new FakeProvider([plan('one'), plan('two')]);
    const review = vi
      .fn<(system: string, prompt: string) => Promise<string>>()
      .mockResolvedValueOnce(reply('reject', ['No test for GET /status'], ['Mention the port']))
      .mockResolvedValueOnce(reply('approve'));

    await planIssue({ issue, provider, config: testConfig(), writer, review, maxRounds: 2 });

    const writerPrompt = userText(provider, 1);
    const blocking = writerPrompt.slice(writerPrompt.indexOf('blocking problems'), writerPrompt.indexOf('Optional advice'));
    expect(blocking).toContain('- No test for GET /status');
    expect(blocking).not.toContain('Mention the port');
    expect(writerPrompt).toContain('Optional advice from the plan reviewer (use it if it helps; it is not required):\n- Mention the port');
  });
});

describe('plan reviewer prompt', () => {
  it.each([true, false])('states the blocking bar, the 3-note cap and followups (tools: %s)', (withTools) => {
    const system = planReviewerSystem(withTools);
    expect(system).toContain('a capable engineer could start work from this plan');
    expect(system).toContain('misses an acceptance criterion');
    expect(system).toContain('has no test for an acceptance criterion');
    expect(system).toContain("outside the ticket's scope");
    expect(system).toContain('clearly infeasible or wrong in this repository');
    expect(system).toContain('at most 3 blocking notes');
    expect(system).toContain('"followups"');
    expect(system).toContain('never a reason to reject');
  });

  it('gives the session reviewer its turn budget', () => {
    expect(planReviewerSystem(true, 15)).toContain('15 turns');
    expect(planReviewerSystem(true, 15)).toContain('by turn 10');
  });

  it('has no earlier-review section on round 1', () => {
    expect(planReviewerPrompt(issue, 'p')).not.toContain('earlier');
  });
});

describe('plan split verdict', () => {
  const children = [
    { title: 'Part 1: server', acceptance: ['GET /status returns 200'] },
    { title: 'Part 2: client', acceptance: ['The page shows it'] },
  ];
  const splitReply = (kids: unknown) => JSON.stringify({ verdict: 'split', notes: ['too big'], followups: [], children: kids });

  it('parses a split with its children', () => {
    expect(parsePlanVerdict(splitReply(children))).toEqual({ verdict: 'split', notes: ['too big'], followups: [], children });
  });

  it('rejects a split with 1 or 5 children, or malformed ones', () => {
    expect(parsePlanVerdict(splitReply([children[0]]))).toBeUndefined();
    expect(parsePlanVerdict(splitReply([...children, ...children, children[0]]))).toBeUndefined();
    expect(parsePlanVerdict(splitReply([children[0], { title: 'x', acceptance: [] }]))).toBeUndefined();
    expect(parsePlanVerdict(splitReply([children[0], { acceptance: ['a'] }]))).toBeUndefined();
    expect(parsePlanVerdict(splitReply(undefined))).toBeUndefined();
  });

  it('planIssue stops after a split and returns the children', async () => {
    const provider = new FakeProvider([plan('big plan'), createFakeResponse({ text: splitReply(children) })]);

    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 3 });

    expect(result.approved).toBe(false);
    expect(result.split).toEqual(children);
    expect(provider.requests).toHaveLength(2);
  });

  it('tells the reviewer about split', () => {
    expect(planReviewerSystem(true)).toContain('"split"');
    expect(planReviewerSystem(false)).toContain('about 30 turns');
  });
});

describe('parsePlanVerdict', () => {
  it('reads followups, and accepts replies without them', () => {
    expect(parsePlanVerdict(reply('reject', ['a'], ['b']))).toEqual({ verdict: 'reject', reason: 'other', notes: ['a'], followups: ['b'] });
    expect(parsePlanVerdict('{"verdict":"reject","notes":["a"]}')).toEqual({ verdict: 'reject', reason: 'other', notes: ['a'], followups: [] });
  });

  it('reads the reason code of a reject; a missing or unknown one becomes other', () => {
    const rejectWith = (reason?: string) => JSON.stringify({ verdict: 'reject', notes: ['a'], ...(reason && { reason }) });
    expect(parsePlanVerdict(rejectWith('too_big'))?.reason).toBe('too_big');
    expect(parsePlanVerdict(rejectWith('vibes'))?.reason).toBe('other');
    expect(parsePlanVerdict(rejectWith())?.reason).toBe('other');
  });

  it('gives an approve no reason', () => {
    expect(parsePlanVerdict('{"verdict":"approve","notes":[],"reason":"too_big"}')?.reason).toBeUndefined();
  });

  it('treats a reject without blocking notes as an approve with its followups', () => {
    expect(parsePlanVerdict(reply('reject', [], ['nit']))).toEqual({ verdict: 'approve', notes: [], followups: ['nit'] });
  });

  it('keeps the notes of an approval as advice, not blocking notes', () => {
    expect(parsePlanVerdict(reply('approve', ['good plan'], ['nit']))).toEqual({ verdict: 'approve', notes: [], followups: ['good plan', 'nit'] });
  });

  it('returns undefined for malformed replies', () => {
    expect(parsePlanVerdict('looks fine')).toBeUndefined();
    expect(parsePlanVerdict('{"verdict":"maybe","notes":[]}')).toBeUndefined();
    expect(parsePlanVerdict('{"verdict":"reject","notes":"x"}')).toBeUndefined();
  });

  it('approves the plan in planIssue when the reviewer rejects without notes', async () => {
    const provider = new FakeProvider([plan('p'), verdict('reject', [], ['Maybe add a log line'])]);
    const result = await planIssue({ issue, provider, config: testConfig(), writer, maxRounds: 1 });
    expect(result).toMatchObject({ approved: true, notes: [], followups: ['Maybe add a log line'] });
  });
});

describe('plannedFiles', () => {
  it('reads the backticked paths of the Files section only, normalised and without repeats', () => {
    const text = [
      '1. Files:',
      '- `src/Board/index.ts`: add the column',
      '- `.\\src\\run\\loop.ts` and `src/board/index.ts` again; call `pickNext()`',
      '2. Approach: change `src/other.ts` too',
    ].join('\n');

    expect(plannedFiles(text)).toEqual(['src/board/index.ts', 'src/run/loop.ts']);
  });

  it('reads a markdown heading section, and finds nothing without one', () => {
    expect(plannedFiles('## Files\n- `a/b.ts`\n## Approach\n- `c.ts`')).toEqual(['a/b.ts']);
    expect(plannedFiles('Just do it with `x.ts`')).toEqual([]);
  });

  it('reads the common shapes planners write', () => {
    expect(plannedFiles('**Files to change**\n- `a/b.ts`\n- `c/d.ts`: why')).toEqual(['a/b.ts', 'c/d.ts']);
    expect(plannedFiles('### Files\n- `a/b.ts`\n### Approach\n- `c.ts`')).toEqual(['a/b.ts']);
    expect(plannedFiles('Files to change:\n`a/b.ts`, `c/d.ts`\n\n2. Approach')).toEqual(['a/b.ts', 'c/d.ts']);
    expect(plannedFiles('Files:\n- src/a.ts: add it\n* src/b.ts\n- Update the docs\n2. Tests')).toEqual(['src/a.ts', 'src/b.ts']);
  });
});

describe('planBrief', () => {
  const base: PlanResult = { plan: 'THE PLAN', approved: true, notes: [], followups: [], rounds: [] };

  it('hands over an approved plan, with no advice section when there are no followups', () => {
    expect(planBrief(base)).toBe('Approved plan (follow it; if you must deviate, say why in your final message):\nTHE PLAN');
  });

  it('adds the followups of the reviewer as optional advice', () => {
    const brief = planBrief({ ...base, followups: ['Cover the empty list'] });
    expect(brief).toContain('Approved plan (follow it; if you must deviate, say why in your final message):\nTHE PLAN');
    expect(brief).toContain('Advice from the plan reviewer (optional):\n- Cover the empty list');
  });

  it('keeps blocking notes as must-address for a plan that was not approved', () => {
    const brief = planBrief({ ...base, approved: false, notes: ['No test for GET /status'], followups: ['Mention the port'] });
    expect(brief).toContain('did not approve');
    expect(brief).toContain('must address these notes');
    expect(brief).toContain('- No test for GET /status');
    expect(brief).toContain('Plan:\nTHE PLAN');
    expect(brief).toContain('Advice from the plan reviewer (optional):\n- Mention the port');
  });
});

describe('planStepCount', () => {
  it('counts top-level steps under Approach, not nested ones', () => {
    const plan = '## Files\n- `a.ts`\n## Approach\n1. one\n   - sub\n2. two\n- three\n## Tests\n- t';
    expect(planStepCount(plan)).toBe(3);
  });

  it('is 0 without an Approach section', () => {
    expect(planStepCount('## Files\n- `a.ts`')).toBe(0);
  });
});

describe('validatePlanShape', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => `- item ${i + 1}`).join('\n');
  const shaped = (build: number, acceptance: number) => `## Build\n${items(build)}\n## Acceptance\n${items(acceptance)}\n## Tests\n- t`;

  it('returns ok for a valid plan', () => {
    expect(validatePlanShape(shaped(6, 5))).toEqual({ ok: true });
  });

  it('names missing_acceptance when the acceptance list is empty or absent', () => {
    for (const text of [shaped(2, 0), '## Build\n- a\n- b']) {
      const result = validatePlanShape(text);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.errors.join('\n')).toContain('missing_acceptance');
    }
  });

  it('rejects more than 6 build bullets', () => {
    const result = validatePlanShape(shaped(7, 2));
    expect(!result.ok && result.errors).toEqual([expect.stringContaining('7 Build bullets')]);
  });

  it('rejects more than 5 acceptance criteria', () => {
    const result = validatePlanShape(shaped(2, 6));
    expect(!result.ok && result.errors).toEqual([expect.stringContaining('6 Acceptance criteria')]);
  });

  it('never starts a plan_reviewer session for a plan with empty acceptance', async () => {
    const write = vi.fn(async () => '1. Files: `src/x.ts`\n2. Approach\n- do it');
    const review = vi.fn(async () => reply('approve'));
    const stages: string[] = [];
    const shapeRejected: number[] = [];

    const result = await planIssue({
      issue,
      provider: new FakeProvider([]),
      config: testConfig(),
      writer,
      write,
      review,
      onStage: (stage) => void stages.push(stage),
      onShapeRejected: (_errors, attempt) => void shapeRejected.push(attempt),
    });

    expect(result).toMatchObject({ approved: false, rounds: [] });
    expect(result.notes[0]).toContain('missing_acceptance');
    expect(write).toHaveBeenCalledTimes(2);
    expect(review).not.toHaveBeenCalled();
    expect(stages).toEqual(['writing', 'writing']);
    expect(shapeRejected).toEqual([1, 2]);
  });
});

describe('untested acceptance criteria', () => {
  const body = '## Acceptance criteria\n- [ ] A unit test asserts the verdict is revise with reason untested-acceptance\n- [ ] Exports are sorted alphabetically\n\n## Owner checks\n- Look at the dashboard in a browser';
  const files = '1. Files: `src/a.ts`\n';
  const covered = `${files}3. Tests:\n- \`src/a.test.ts\`: verdict is revise with reason untested-acceptance\n- \`src/b.test.ts\`: sorts exports alphabetically\n4. Out of scope: none`;

  it('flags a criterion whose Tests section names no test, with the verdict reject and the reason code', async () => {
    const text = `${files}3. Tests:\n- \`src/a.test.ts\`: verdict is revise with reason untested-acceptance\n4. Out of scope: none`;
    expect(untestedAcceptance(body, text)).toEqual(['Exports are sorted alphabetically']);
    const provider = new FakeProvider([]);
    const review = vi.fn();
    const result = await reviewPlan({ ...issue, body }, text, provider, testConfig(), { review });
    expect(result).toMatchObject({ verdict: 'reject', reason: 'untested-acceptance' });
    expect(result.notes[0]).toContain('Exports are sorted alphabetically');
    expect(provider.requests).toHaveLength(0);
    expect(review).not.toHaveBeenCalled();
  });

  it('passes a plan whose criteria all name tests, including a paraphrase, and goes on to the reviewer', async () => {
    expect(untestedAcceptance(body, covered)).toEqual([]);
    const provider = new FakeProvider([verdict('approve')]);
    const result = await reviewPlan({ ...issue, body }, covered, provider, testConfig());
    expect(result.verdict).toBe('approve');
    expect(provider.requests).toHaveLength(1);
  });

  it('does not count a test line that only shares one word with the criterion', () => {
    const text = `${files}3. Tests:\n- \`src/b.test.ts\`: exports a function\n- \`src/a.test.ts\`: verdict is revise with reason untested-acceptance`;
    expect(untestedAcceptance(body, text)).toEqual(['Exports are sorted alphabetically']);
  });

  it('does not flag Owner checks items', () => {
    const only = '## Acceptance criteria\n- Exports are sorted alphabetically\n\n## Owner checks\n- Check the page looks right on a phone';
    expect(untestedAcceptance(only, `${files}3. Tests:\n- \`src/b.test.ts\`: sorts exports alphabetically`)).toEqual([]);
  });

  it('leaves a ticket without an Acceptance criteria section to the shape check', () => {
    expect(untestedAcceptance('Just do it', files)).toEqual([]);
  });

  it('does not offer untested-acceptance to the LLM reviewer', () => {
    expect(planReviewerSystem(false)).not.toContain('untested-acceptance');
  });
});
