import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalBoard } from '../board/index.js';
import { testConfig } from '../config/test-config.js';
import { FakeGitHub } from '../github/fake.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ReviewStore } from '../review/store.js';
import { answerChat, ChatStore, type ChatContext } from './chat.js';
import { handleSpecAnswer, SpecStore, type SpecDeps } from './spec.js';

const context: ChatContext = { snapshot: 'Factory: open.', recentEvents: [], openIssueTitles: [], pendingProposalTitles: [] };

const OWNER_WORDS = 'I want the barn off on its own, in a grid of three by two.';

const visualSpec = {
  summary: 'Barn grid in the town',
  ownerSees: 'Six barns in a grid, away from the hub',
  acceptance: ['Barns sit in 3 columns and 2 rows'],
  openQuestions: ['How far from the hub?'],
  visual: true,
  values: [{ item: 'Barn 1', value: 'x=40 y=60 w=32 h=24' }],
};

describe('owner requests become specs', () => {
  let dir: string;
  let board: LocalBoard;
  let github: FakeGitHub;
  let createIssue: MockInstance<FakeGitHub['createIssue']>;
  let reviews: ReviewStore;
  let deps: SpecDeps;
  let chat: ChatStore;
  let pendingHook: Promise<void>;
  const drawPlan = vi.fn();
  const commitPicture = vi.fn();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-spec-'));
    board = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
    github = new FakeGitHub();
    createIssue = vi.spyOn(github, 'createIssue');
    drawPlan.mockReset().mockResolvedValue({ summary: 'Barn 1 at x=40 y=60', file: { name: 'plan.svg', data: Buffer.from('<svg/>') } });
    commitPicture.mockReset().mockResolvedValue(undefined);
    pendingHook = Promise.resolve();
    reviews = new ReviewStore({
      board,
      dir: join(dir, 'reviews'),
      onSpecAnswered: (request) => {
        pendingHook = handleSpecAnswer(deps, request);
      },
    });
    deps = { store: new SpecStore({ stateDir: dir }), github, reviews, drawPlan, commitPicture };
    chat = new ChatStore({ stateDir: dir });
  });

  afterEach(() => {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function say(message: string, replies: string[]) {
    return answerChat({
      provider: new FakeProvider(replies.map((text) => createFakeResponse({ text }))),
      config: testConfig(),
      store: chat,
      context,
      message,
      reviews,
      specs: deps,
    });
  }

  it('asks the open questions and files nothing until they are answered', async () => {
    const first = await say(OWNER_WORDS, [`SPEC: ${JSON.stringify({ ...visualSpec, visual: false })}`]);
    expect(first.reply).toContain('How far from the hub?');
    expect(deps.store.list()).toMatchObject([{ status: 'questions', request: OWNER_WORDS }]);
    expect(createIssue).not.toHaveBeenCalled();
    expect(reviews.listOpen()).toEqual([]);

    const second = await say('Ten tiles.', [`ANSWERS: ${JSON.stringify({ ...visualSpec, visual: false, openQuestions: [] })}`]);
    expect(second.reply).toContain('Filed #');
    expect(createIssue).toHaveBeenCalledTimes(1);
  });

  it('draws a visual request, files it as a blocking review, and files tickets only after approval', async () => {
    await say(OWNER_WORDS, [`SPEC: ${JSON.stringify(visualSpec)}`]);
    await say('Ten tiles.', [`ANSWERS: ${JSON.stringify({ ...visualSpec, openQuestions: [] })}`]);

    expect(drawPlan).toHaveBeenCalledTimes(1);
    expect(createIssue).not.toHaveBeenCalled();
    const [request] = reviews.listOpen();
    expect(request).toMatchObject({ blocking: true, fromRole: 'ceo', files: ['plan.svg'] });

    reviews.answer(request!.id, { decision: 'approve' });
    await pendingHook;

    expect(commitPicture).toHaveBeenCalledTimes(1);
    const picturePath = commitPicture.mock.calls[0]![0] as string;
    expect(picturePath).toMatch(/^docs\/visual\/.+\.svg$/);
    expect(createIssue).toHaveBeenCalledTimes(1);
    const issue = createIssue.mock.calls[0]![0] as { body: string; labels: string[] };
    expect(issue.body).toContain('## What the owner asked for');
    expect(issue.body).toContain(`> ${OWNER_WORDS}`);
    expect(issue.body).toContain(picturePath);
    expect(issue.body).toContain('| Barn 1 | x=40 y=60 w=32 h=24 |');
    expect(issue.labels).toContain('owner-signoff');
    expect(deps.store.list()[0]).toMatchObject({ status: 'filed', issues: [expect.any(Number)] });
  });

  it('sends the owner\'s change note back to the artist and asks again', async () => {
    await say(OWNER_WORDS, [`SPEC: ${JSON.stringify({ ...visualSpec, openQuestions: [] })}`]);
    const [first] = reviews.listOpen();

    reviews.answer(first!.id, { decision: 'changes', note: 'Move the barns further right' });
    await pendingHook;

    expect(drawPlan).toHaveBeenCalledTimes(2);
    expect(drawPlan.mock.calls[1]![1]).toBe('Move the barns further right');
    const open = reviews.listOpen();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ blocking: true });
    expect(open[0]!.id).not.toBe(first!.id);
    expect(createIssue).not.toHaveBeenCalled();
    expect(deps.store.list()[0]).toMatchObject({ status: 'awaiting_approval', reviewId: open[0]!.id });
  });

  it('files a non-visual request without a picture', async () => {
    const answer = await say('Add a retry to the sync job.', [
      `SPEC: ${JSON.stringify({ ...visualSpec, summary: 'Retry the sync job', visual: false, openQuestions: [], values: [] })}`,
    ]);
    expect(answer.reply).toContain('Filed #');
    expect(drawPlan).not.toHaveBeenCalled();
    expect(reviews.listOpen()).toEqual([]);
    expect(commitPicture).not.toHaveBeenCalled();
    const issue = createIssue.mock.calls[0]![0] as { body: string; labels: string[] };
    expect(issue.body).toContain('> Add a retry to the sync job.');
    expect(issue.body).not.toContain('docs/visual');
    expect(issue.labels).not.toContain('owner-signoff');
  });
});
