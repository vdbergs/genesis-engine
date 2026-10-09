import { DEFAULT_SERVER, type ApiOptions } from './api';

/** The jobs an agent can hold (see docs/model-routing-plan.md). */
/** `checks`: a test run Genesis does itself (browser tests, the verify after merging main). */
export type StaffRole = 'planner' | 'plan_reviewer' | 'worker' | 'checks' | 'reviewer' | 'critic' | 'qa' | 'artist' | 'auditor' | 'performance_reviewer' | 'foreman';
export type StaffStatus = 'working' | 'done' | 'failed' | 'stopped';

/** One agent session, as `GET /api/staff` lists it. */
export interface StaffMember {
  /** Session id, e.g. "s-42": stable and URL-safe. */
  id: string;
  role: StaffRole;
  /** Config model key: 'sonnet', 'opus', 'haiku', … */
  model: string;
  issue: number;
  /** The ticket's title. */
  title: string;
  /** 1-based worker round; 1 for the other roles. */
  round: number;
  status: StaffStatus;
  /** Epoch ms. */
  startedAt: number;
  endedAt: number | null;
  /** Epoch ms of the newest line (or startedAt). */
  lastActivityAt: number;
  /** Model turns so far (0 for single-call roles). */
  turns: number;
  tokens: { input: number; output: number };
  /** The newest line's text: one line, at most 160 chars. */
  lastLine: string | null;
  /** 'approve', 'reject', 'tests passed', 'tests failed', 'turn limit', 'stopped', 'error', … */
  outcome: string | null;
}

export interface StaffView {
  /** Status 'working', oldest first. */
  working: StaffMember[];
  /** Ended sessions, newest first, at most 30. */
  recent: StaffMember[];
}

/**
 * How the terminal shows a line: `say` the agent's words, `tool` a tool call, `output` its
 * result, `test` Genesis's own test run, `status` lifecycle, `verdict` a reviewer's verdict.
 */
export type StaffLineKind = 'say' | 'tool' | 'output' | 'test' | 'status' | 'verdict';

export interface StaffLine {
  /** Increasing per board; the `after` cursor for the next read. */
  id: number;
  /** Epoch ms. */
  at: number;
  kind: StaffLineKind;
  /** May span several lines; at most 4000 chars. */
  text: string;
}

export interface StaffDetail {
  member: StaffMember;
  /** Lines with id > after (all when after is absent), oldest first, at most 500. */
  lines: StaffLine[];
}

/** What the Staff panel needs from a backend: the real server or the fixture. */
export interface StaffApi {
  view(): Promise<StaffView>;
  /** One member and its lines after the `after` cursor. */
  detail(id: string, after?: number): Promise<StaffDetail>;
}

/** Typed client for `/api/staff` on `genesis serve`. */
export class ServerStaffApi implements StaffApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async view(): Promise<StaffView> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/staff`);
    if (res.status === 404) throw new Error('This server has no local board (tracker: local)');
    if (!res.ok) throw new Error(`staff failed: HTTP ${res.status}`);
    return (await res.json()) as StaffView;
  }

  async detail(id: string, after?: number): Promise<StaffDetail> {
    const query = after === undefined ? '' : `?after=${after}`;
    const res = await this.fetchImpl(`${this.baseUrl}/api/staff/${encodeURIComponent(id)}${query}`);
    if (res.status === 404) throw new Error(`${id} is not on the staff board`);
    if (!res.ok) throw new Error(`staff member failed: HTTP ${res.status}`);
    return (await res.json()) as StaffDetail;
  }
}

/** A fixture member's script: what it has said so far, and what it says next, in a loop. */
interface FixtureSession {
  member: StaffMember;
  lines: StaffLine[];
  script: Array<Pick<StaffLine, 'kind' | 'text'>>;
  next: number;
}

/** How often a working fixture member says something new, so the live view visibly moves. */
export const FIXTURE_LINE_MS = 2_000;

const WORKER_SCRIPT: Array<Pick<StaffLine, 'kind' | 'text'>> = [
  { kind: 'say', text: 'Reading the ticket and the files it touches.' },
  { kind: 'tool', text: 'Read: client/src/hud/board-panel.ts' },
  { kind: 'output', text: '412 lines' },
  { kind: 'tool', text: 'Grep: "mountBoardPanel" in client/src' },
  { kind: 'output', text: 'client/src/main.ts:414\nclient/src/hud/board-panel.test.ts:3' },
  { kind: 'say', text: 'The panel follows the board: a list, a detail dialog and a refresh while open.' },
  { kind: 'tool', text: 'Edit: client/src/hud/staff-panel.ts' },
  { kind: 'output', text: 'Applied 1 edit' },
  { kind: 'tool', text: 'Bash: npx vitest run src/hud' },
  { kind: 'output', text: ' ✓ src/hud/staff-panel.test.ts (9 tests)\n Test Files  1 passed (1)' },
  { kind: 'say', text: 'Tests pass. Checking the phone layout next.' },
];

const REVIEW_SCRIPT: Array<Pick<StaffLine, 'kind' | 'text'>> = [
  { kind: 'say', text: 'Reading the diff against main.' },
  { kind: 'tool', text: 'Bash: git diff main --stat' },
  { kind: 'output', text: ' src/limits/index.ts | 24 ++++++---\n 1 file changed, 18 insertions(+), 6 deletions(-)' },
  { kind: 'say', text: 'The pause path is covered; checking the resume path.' },
];

const PLAN_SCRIPT: Array<Pick<StaffLine, 'kind' | 'text'>> = [
  { kind: 'tool', text: 'Scout: find where the routing table is read' },
  { kind: 'output', text: 'src/config/index.ts loads roles; src/dispatch/route.ts picks the model.' },
  { kind: 'say', text: 'Step 1: add a routing rule for chores. Step 2: a test per rule.' },
];

/** Fixture mode: a believable crew kept in memory; working members gain a line every couple of seconds. */
export class FixtureStaffApi implements StaffApi {
  private readonly sessions: FixtureSession[] = [];
  private readonly clock: () => number;
  private lastTick: number;
  private lineId = 0;

  constructor(now: number = Date.now(), clock: () => number = Date.now) {
    this.clock = clock;
    this.lastTick = now;
    const min = 60_000;
    const add = (
      member: Omit<StaffMember, 'endedAt' | 'lastActivityAt' | 'lastLine' | 'outcome' | 'status'> & Partial<StaffMember>,
      history: Array<Pick<StaffLine, 'kind' | 'text'>>,
      script: Array<Pick<StaffLine, 'kind' | 'text'>> = [],
    ): void => {
      const full: StaffMember = {
        status: 'working',
        endedAt: null,
        lastActivityAt: member.startedAt,
        lastLine: null,
        outcome: null,
        ...member,
      };
      const ends = full.endedAt ?? now;
      const step = Math.max(1, Math.floor((ends - full.startedAt) / Math.max(1, history.length)));
      const lines = history.map((l, i) => ({ id: ++this.lineId, at: full.startedAt + i * step, ...l }));
      const last = lines[lines.length - 1];
      if (last) {
        full.lastActivityAt = last.at;
        full.lastLine = oneLine(last.text);
      }
      this.sessions.push({ member: full, lines, script, next: 0 });
    };

    // Working: oldest first.
    add(
      { id: 's-101', role: 'worker', model: 'opus', issue: 228, title: 'Headroom shaper trial', round: 3, startedAt: now - 41 * min, turns: 58, tokens: { input: 1_840_000, output: 61_000 } },
      [
        { kind: 'status', text: 'Started round 3 on opus' },
        { kind: 'say', text: 'Round 2 failed the tests on the shaper timeout. Starting from that failure.' },
        { kind: 'tool', text: 'Bash: npm test -- src/headroom' },
        { kind: 'output', text: 'FAIL src/headroom/shaper.test.ts > times out after 30s' },
      ],
      WORKER_SCRIPT,
    );
    add(
      { id: 's-102', role: 'worker', model: 'sonnet', issue: 233, title: 'Board panel in the web view', round: 1, startedAt: now - 27 * min, turns: 34, tokens: { input: 912_000, output: 28_400 } },
      [
        { kind: 'status', text: 'Started round 1 on sonnet' },
        { kind: 'say', text: 'Plan approved. Building the lanes first.' },
        { kind: 'tool', text: 'Read: client/src/data/board-api.ts' },
        { kind: 'output', text: '198 lines' },
      ],
      WORKER_SCRIPT,
    );
    add(
      { id: 's-103', role: 'worker', model: 'sonnet', issue: 236, title: 'Gauge reads 110% after a raise', round: 2, startedAt: now - 15 * min, turns: 19, tokens: { input: 402_000, output: 11_900 } },
      [
        { kind: 'status', text: 'Started round 2 on sonnet' },
        { kind: 'say', text: 'The reviewer wants the clamp in the store, not the view.' },
        { kind: 'tool', text: 'Edit: client/src/data/store.ts' },
      ],
      WORKER_SCRIPT,
    );
    add(
      { id: 's-104', role: 'worker', model: 'sonnet', issue: 235, title: 'Docs: the local-first workflow', round: 1, startedAt: now - 6 * min, turns: 7, tokens: { input: 88_000, output: 4_100 } },
      [
        { kind: 'status', text: 'Started round 1 on sonnet' },
        { kind: 'tool', text: 'Read: docs/local-first-workflow.md' },
      ],
      WORKER_SCRIPT,
    );
    add(
      { id: 's-105', role: 'planner', model: 'opus', issue: 234, title: 'Laya: quick decisions for triage', round: 1, startedAt: now - 4 * min, turns: 6, tokens: { input: 120_000, output: 6_300 } },
      [{ kind: 'status', text: 'Started planning on opus' }],
      PLAN_SCRIPT,
    );
    add(
      { id: 's-106', role: 'plan_reviewer', model: 'opus', issue: 232, title: 'Planner: room to finish the plan', round: 1, startedAt: now - 2 * min, turns: 0, tokens: { input: 31_000, output: 0 } },
      [
        { kind: 'status', text: 'Reviewing the plan on opus' },
        { kind: 'say', text: 'Checking the plan covers the turn budget and the hand-off.' },
      ],
    );
    add(
      { id: 's-107', role: 'reviewer', model: 'sonnet', issue: 231, title: 'CI: time the test step out', round: 1, startedAt: now - 3 * min, turns: 5, tokens: { input: 64_000, output: 2_200 } },
      [{ kind: 'status', text: 'Reviewing on sonnet' }],
      REVIEW_SCRIPT,
    );
    add(
      { id: 's-108', role: 'critic', model: 'opus', issue: 229, title: 'Headroom: fail closed when the proxy is down', round: 1, startedAt: now - 1 * min, turns: 0, tokens: { input: 22_000, output: 0 } },
      [{ kind: 'status', text: 'Critic reading the change on opus' }],
    );

    add(
      { id: 's-109', role: 'qa', model: 'sonnet', issue: 226, title: 'Staff: a QA card', round: 1, startedAt: now - 1 * min, turns: 0, tokens: { input: 18_000, output: 0 } },
      [{ kind: 'status', text: 'QA checking the change in the running app on sonnet' }],
    );

    // Recently finished: newest first.
    add(
      { id: 's-99', role: 'reviewer', model: 'sonnet', issue: 227, title: 'CEO: skip work already done', round: 1, status: 'done', startedAt: now - 22 * min, endedAt: now - 19 * min, turns: 4, tokens: { input: 51_000, output: 1_900 }, outcome: 'approve' },
      [
        { kind: 'status', text: 'Reviewing on sonnet' },
        { kind: 'tool', text: 'Bash: git diff main --stat' },
        { kind: 'verdict', text: 'Approved\n- Skips tickets whose change is already on main\n- Covered by a test' },
      ],
    );
    add(
      { id: 's-98', role: 'worker', model: 'sonnet', issue: 236, title: 'Gauge reads 110% after a raise', round: 1, status: 'failed', startedAt: now - 48 * min, endedAt: now - 30 * min, turns: 40, tokens: { input: 1_020_000, output: 30_500 }, outcome: 'tests failed' },
      [
        { kind: 'status', text: 'Started round 1 on sonnet' },
        { kind: 'tool', text: 'Edit: client/src/hud/gauges.ts' },
        { kind: 'test', text: 'Tests failed\nFAIL src/hud/gauges.test.ts > clamps at 100%' },
      ],
    );
    add(
      { id: 's-97', role: 'critic', model: 'opus', issue: 225, title: 'Painterly pass on the factory', round: 1, status: 'done', startedAt: now - 70 * min, endedAt: now - 66 * min, turns: 0, tokens: { input: 40_000, output: 1_200 }, outcome: 'reject' },
      [
        { kind: 'status', text: 'Critic reading the change on opus' },
        { kind: 'verdict', text: 'Rejected\n- The roof still clips the camera\n- No test for the new material' },
      ],
    );
    add(
      { id: 's-96', role: 'worker', model: 'opus', issue: 228, title: 'Headroom shaper trial', round: 2, status: 'stopped', startedAt: now - 120 * min, endedAt: now - 75 * min, turns: 80, tokens: { input: 2_400_000, output: 70_000 }, outcome: 'turn limit' },
      [
        { kind: 'status', text: 'Started round 2 on opus' },
        { kind: 'status', text: 'Turn limit reached' },
      ],
    );
  }

  /** Let each working member say what its script says next, one line per elapsed tick. */
  private advance(): void {
    const now = this.clock();
    const ticks = Math.min(20, Math.floor((now - this.lastTick) / FIXTURE_LINE_MS));
    if (ticks <= 0) return;
    this.lastTick += ticks * FIXTURE_LINE_MS;
    for (let t = 0; t < ticks; t += 1) {
      for (const s of this.sessions) {
        if (s.member.status !== 'working' || s.script.length === 0) continue;
        const line = { id: ++this.lineId, at: now, ...s.script[s.next % s.script.length]! };
        s.next += 1;
        s.lines.push(line);
        s.member.lastLine = oneLine(line.text);
        s.member.lastActivityAt = now;
        if (line.kind === 'tool') s.member.turns += 1;
        s.member.tokens.input += 9_000;
        s.member.tokens.output += 350;
      }
    }
  }

  view(): Promise<StaffView> {
    this.advance();
    const members = this.sessions.map((s) => s.member);
    return Promise.resolve(
      structuredClone({
        working: members.filter((m) => m.status === 'working').sort((a, b) => a.startedAt - b.startedAt),
        recent: members.filter((m) => m.status !== 'working').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)),
      }),
    );
  }

  detail(id: string, after?: number): Promise<StaffDetail> {
    this.advance();
    const s = this.sessions.find((x) => x.member.id === id);
    if (!s) return Promise.reject(new Error(`${id} is not on the staff board`));
    const lines = s.lines.filter((l) => after === undefined || l.id > after).slice(0, 500);
    return Promise.resolve(structuredClone({ member: s.member, lines }));
  }
}

/** A line's text as one line for a card, at most 160 chars (as the server cuts it). */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}
