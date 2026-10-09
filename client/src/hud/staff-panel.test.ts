// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaffApi, StaffDetail, StaffLine, StaffMember, StaffView } from '../data';
import { FixtureStaffApi } from '../data';
import { formatDuration, mountStaffPanel, outcomeText, roleCounts, roleName, testTone, type StaffPanel } from './staff-panel';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

const NOW = 1_000_000_000;

function member(id: string, extra: Partial<StaffMember> = {}): StaffMember {
  return {
    id,
    role: 'worker',
    model: 'sonnet',
    issue: 233,
    title: 'Board panel in the web view',
    round: 1,
    status: 'working',
    startedAt: NOW - 12 * 60_000,
    endedAt: null,
    lastActivityAt: NOW,
    turns: 34,
    tokens: { input: 900_000, output: 12_000 },
    lastLine: 'Bash: npm test',
    outcome: null,
    ...extra,
  };
}

/** A staff backend the test steers: who works, and each member's lines. */
class FakeStaff implements StaffApi {
  working: StaffMember[] = [];
  recent: StaffMember[] = [];
  lines = new Map<string, StaffLine[]>();
  views = 0;
  details: Array<{ id: string; after: number | undefined }> = [];
  private nextId = 1;

  say(id: string, kind: StaffLine['kind'], text: string): StaffLine {
    const line = { id: this.nextId++, at: NOW, kind, text };
    this.lines.set(id, [...(this.lines.get(id) ?? []), line]);
    return line;
  }

  view(): Promise<StaffView> {
    this.views += 1;
    return Promise.resolve(structuredClone({ working: this.working, recent: this.recent }));
  }

  detail(id: string, after?: number): Promise<StaffDetail> {
    this.details.push({ id, after });
    const m = [...this.working, ...this.recent].find((x) => x.id === id);
    if (!m) return Promise.reject(new Error(`${id} is not on the staff board`));
    const lines = (this.lines.get(id) ?? []).filter((l) => after === undefined || l.id > after);
    return Promise.resolve(structuredClone({ member: m, lines }));
  }
}

describe('staff panel helpers', () => {
  it('counts roles in pipeline order, in plain words', () => {
    const crew = [member('a'), member('b'), member('c', { role: 'critic' }), member('d', { role: 'plan_reviewer' }), member('e', { role: 'reviewer' })];
    expect(roleCounts(crew)).toBe('1 ticket: 1 plan reviewer · 2 workers · 1 reviewer · 1 critic');
    expect(roleCounts([])).toBe('');
  });

  it('names the auditor and performance reviewer', () => {
    const crew = [member('a', { role: 'auditor' }), member('b', { role: 'performance_reviewer' })];
    expect(roleCounts(crew)).toBe('1 ticket: 1 auditor · 1 performance reviewer');
    expect(roleName('performance_reviewer')).toBe('Performance reviewer');
  });

  it('formats time on task, outcomes and test lines', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(12 * 60_000 + 30_000)).toBe('12m');
    expect(formatDuration(65 * 60_000)).toBe('1h 05m');
    expect(formatDuration(-1)).toBe('0s');
    expect(outcomeText('approve')).toBe('approved');
    expect(outcomeText('turn limit')).toBe('turn limit');
    expect(outcomeText(null)).toBe('no outcome');
    expect(testTone('Tests passed\n12 passed, 0 failed')).toBe('pass');
    expect(testTone('Tests failed\nFAIL x.test.ts')).toBe('fail');
  });
});

describe('mountStaffPanel', () => {
  let root: HTMLElement;
  let panel: StaffPanel;
  let api: FakeStaff;
  let now: number;
  let hidden: boolean;

  const q = <T extends Element = HTMLElement>(testid: string): T => root.querySelector(`[data-testid="${testid}"]`) as T;
  const all = (testid: string, scope: ParentNode = root): HTMLElement[] => [...scope.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)];
  const tick = async (ms: number): Promise<void> => {
    now += ms;
    vi.advanceTimersByTime(ms);
    await flush();
  };
  const mount = (): void => {
    panel = mountStaffPanel(root, api, { now: () => now, visible: () => !hidden });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    now = NOW;
    hidden = false;
    root = document.createElement('div');
    document.body.append(root);
    api = new FakeStaff();
    api.working = [
      member('s-2', { role: 'reviewer', issue: 231, title: 'CI: time the test step out', model: 'opus', turns: 0, startedAt: NOW - 3 * 60_000 }),
      member('s-1', { round: 2, lastLine: 'Edit: client/src/hud/staff-panel.ts' }),
    ];
    api.recent = [member('s-0', { role: 'critic', status: 'done', endedAt: NOW - 60_000, outcome: 'reject', issue: 225, title: 'Painterly pass' })];
    mount();
  });

  afterEach(() => {
    panel.destroy();
    root.remove();
    vi.useRealTimers();
  });

  it('opens as a dialog listing who works, with their details, in pipeline order', async () => {
    expect(q('staff-panel').hidden).toBe(true);
    panel.open();
    await flush();
    expect(q('staff-panel').hidden).toBe(false);
    expect(q('staff-panel').getAttribute('role')).toBe('dialog');
    expect(q('staff-counts').textContent).toBe('2 tickets: 1 worker · 1 reviewer');
    const cards = all('staff-card-s-1').concat(all('staff-card-s-2'));
    expect(cards).toHaveLength(2);
    const order = [...q('staff-working').querySelectorAll<HTMLElement>('.ge-staff-card')].map((c) => c.dataset.id);
    expect(order).toEqual(['s-1', 's-2']);
    expect(q('staff-working').querySelector('h4')!.textContent).toBe('Working (2)');

    const worker = q('staff-card-s-1');
    const text = (id: string): string | null => worker.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
    expect(text('staff-role')).toBe('Worker');
    expect(text('staff-model')).toBe('sonnet');
    expect(text('staff-round')).toBe('round 2');
    expect(text('staff-ticket')).toBe('#233 Board panel in the web view');
    expect(text('staff-time')).toBe('12m');
    expect(text('staff-stats')).toBe('34 turns · 912k tokens');
    expect(text('staff-last-line')).toBe('Edit: client/src/hud/staff-panel.ts');
    // Round 1 says nothing about rounds; a single-call role shows no turns.
    expect(q('staff-card-s-2').querySelector('[data-testid="staff-round"]')).toBeNull();
    expect(q('staff-card-s-2').querySelector('[data-testid="staff-stats"]')!.textContent).toBe('912k tokens');
  });

  it('keeps recent ones behind a toggle, with their outcome', async () => {
    panel.open();
    await flush();
    const toggle = q('staff-recent-toggle');
    expect(toggle.textContent).toBe('Recently finished (1)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(q('staff-recent-list').hidden).toBe(true);
    toggle.click();
    expect(q('staff-recent-list').hidden).toBe(false);
    expect(q('staff-card-s-0').querySelector('[data-testid="staff-outcome"]')!.textContent).toBe('rejected');
  });

  it('says when nobody is working', async () => {
    api.working = [];
    panel.open();
    await flush();
    expect(q('staff-empty').textContent).toBe('Nobody is working right now.');
    expect(q('staff-counts').textContent).toBe('Nobody is working right now.');
  });

  it('re-reads every 3 seconds, redraws only on change, and keeps focus and the open toggle', async () => {
    panel.open();
    await flush();
    q('staff-recent-toggle').click();
    const before = q('staff-card-s-1');
    await tick(3_000);
    expect(api.views).toBe(2);
    expect(q('staff-card-s-1')).toBe(before);
    // Times on task tick without a redraw.
    expect(before.querySelector('[data-testid="staff-time"]')!.textContent).toBe('12m');

    q('staff-card-s-2').focus();
    api.working = [...api.working, member('s-3', { role: 'critic', issue: 229, title: 'Headroom: fail closed' })];
    await tick(3_000);
    expect(api.views).toBe(3);
    expect(q('staff-card-s-1')).not.toBe(before);
    expect(q('staff-counts').textContent).toBe('3 tickets: 1 worker · 1 reviewer · 1 critic');
    expect(document.activeElement).toBe(q('staff-card-s-2'));
    expect(q('staff-recent-list').hidden).toBe(false);
  });

  it('skips its re-reads while the page is hidden, and re-reads at once when nudged', async () => {
    panel.refresh();
    await flush();
    expect(api.views).toBe(0);
    panel.open();
    await flush();
    hidden = true;
    await tick(9_000);
    expect(api.views).toBe(1);
    hidden = false;
    panel.refresh();
    await flush();
    expect(api.views).toBe(2);
  });

  describe('the terminal', () => {
    /** jsdom has no layout: give the terminal a height and a scroll position the test controls. */
    let scrollTop: number;
    const layout = (term: HTMLElement, lineHeight = 20, viewport = 100): void => {
      scrollTop = 0;
      Object.defineProperty(term, 'scrollHeight', { configurable: true, get: () => term.childElementCount * lineHeight });
      Object.defineProperty(term, 'clientHeight', { configurable: true, get: () => viewport });
      Object.defineProperty(term, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (v: number) => {
          scrollTop = Math.max(0, Math.min(v, Math.max(0, term.childElementCount * lineHeight - viewport)));
        },
      });
    };
    const lines = (): string[] => all('staff-line').map((l) => l.textContent ?? '');

    const openS1 = async (): Promise<void> => {
      panel.open();
      await flush();
      layout(q('staff-terminal'));
      q('staff-card-s-1').click();
      await flush();
    };

    it("opens a member's terminal with its details and lines by kind", async () => {
      api.say('s-1', 'status', 'Started round 2 on sonnet');
      api.say('s-1', 'say', 'Reading the ticket.');
      api.say('s-1', 'tool', 'Bash: npm test');
      api.say('s-1', 'output', '12 passed');
      api.say('s-1', 'test', 'Tests failed\nFAIL a.test.ts');
      api.say('s-1', 'verdict', 'Approved\n- Covered by a test');
      await openS1();
      expect(q('staff-detail').hidden).toBe(false);
      expect(q('staff-detail').getAttribute('role')).toBe('dialog');
      expect(q('staff-detail-title').textContent).toBe('Worker on #233');
      expect(q('staff-fact-ticket').textContent).toBe('#233 Board panel in the web view');
      expect(q('staff-fact-model').textContent).toBe('sonnet');
      expect(q('staff-fact-round').textContent).toBe('2');
      expect(q('staff-fact-status').textContent).toBe('working');
      expect(q('staff-fact-started').textContent).toBe(new Date(NOW - 12 * 60_000).toLocaleTimeString());
      expect(q('staff-fact-duration').textContent).toBe('12m');
      expect(q('staff-fact-turns').textContent).toBe('34');
      expect(q('staff-fact-tokens').textContent).toBe('900k in · 12k out');
      expect(api.details).toEqual([{ id: 's-1', after: undefined }]);

      const rows = all('staff-line');
      expect(rows.map((r) => r.dataset.kind)).toEqual(['status', 'say', 'tool', 'output', 'test', 'verdict']);
      expect(rows[2]!.textContent).toBe('$ Bash: npm test');
      expect(rows[4]!.dataset.tone).toBe('fail');
      expect(rows[5]!.querySelector('.ge-term-verdict-head')!.getAttribute('data-tone')).toBe('good');
      expect(rows[5]!.textContent).toBe('Approved\n- Covered by a test');
    });

    it('appends new lines from the after cursor', async () => {
      api.say('s-1', 'say', 'one');
      const last = api.say('s-1', 'say', 'two');
      await openS1();
      expect(lines()).toEqual(['one', 'two']);
      api.say('s-1', 'tool', 'Read: x.ts');
      await tick(1_500);
      expect(api.details[1]).toEqual({ id: 's-1', after: last.id });
      expect(lines()).toEqual(['one', 'two', '$ Read: x.ts']);
      await tick(1_500);
      expect(lines()).toHaveLength(3);
    });

    it('follows at the bottom, stops when scrolled up, and jumps back to the latest', async () => {
      for (let i = 0; i < 10; i += 1) api.say('s-1', 'say', `line ${i}`);
      await openS1();
      const term = q('staff-terminal');
      expect(term.scrollTop).toBe(10 * 20 - 100);
      expect(q('staff-jump').hidden).toBe(true);

      api.say('s-1', 'say', 'line 10');
      await tick(1_500);
      expect(term.scrollTop).toBe(11 * 20 - 100);

      term.scrollTop = 0;
      term.dispatchEvent(new Event('scroll'));
      expect(q('staff-jump').hidden).toBe(false);
      api.say('s-1', 'say', 'line 11');
      api.say('s-1', 'say', 'line 12');
      await tick(1_500);
      expect(term.scrollTop).toBe(0);
      expect(q('staff-jump').textContent).toBe('Jump to latest (2 new)');

      q('staff-jump').click();
      expect(term.scrollTop).toBe(13 * 20 - 100);
      expect(q('staff-jump').hidden).toBe(true);
      api.say('s-1', 'say', 'line 13');
      await tick(1_500);
      expect(term.scrollTop).toBe(14 * 20 - 100);
    });

    it('shows model text as text, never as markup', async () => {
      api.say('s-1', 'say', '<img src=x onerror="window.__pwned=1">');
      api.say('s-1', 'tool', 'Bash: echo <b>bold</b>');
      await openS1();
      expect(q('staff-terminal').querySelector('img, b')).toBeNull();
      expect(lines()).toEqual(['<img src=x onerror="window.__pwned=1">', '$ Bash: echo <b>bold</b>']);
    });

    it("stops polling an ended member after a read with no new lines, and says how it finished", async () => {
      api.say('s-1', 'say', 'almost done');
      await openS1();
      const m = api.working.find((x) => x.id === 's-1')!;
      api.working = api.working.filter((x) => x !== m);
      api.recent = [{ ...m, status: 'done', endedAt: NOW, outcome: 'tests passed' }, ...api.recent];
      api.say('s-1', 'test', 'Tests passed');
      await tick(1_500);
      expect(lines()).toEqual(['almost done', 'Tests passed']);
      expect(q('staff-finished').hidden).toBe(true);
      await tick(1_500);
      expect(q('staff-finished').hidden).toBe(false);
      expect(q('staff-finished').textContent).toBe('Finished: tests passed');
      expect(q('staff-fact-outcome').textContent).toBe('tests passed');
      const reads = api.details.length;
      await tick(6_000);
      expect(api.details.length).toBe(reads);
    });

    it('skips its polls while the page is hidden', async () => {
      await openS1();
      hidden = true;
      await tick(6_000);
      expect(api.details).toHaveLength(1);
      hidden = false;
      await tick(1_500);
      expect(api.details).toHaveLength(2);
    });

    it('caps the page at 2000 lines, dropping the oldest', async () => {
      for (let i = 0; i < 1_990; i += 1) api.say('s-1', 'output', `old ${i}`);
      await openS1();
      for (let i = 0; i < 20; i += 1) api.say('s-1', 'output', `new ${i}`);
      await tick(1_500);
      const shown = lines();
      expect(shown).toHaveLength(2_000);
      expect(shown[0]).toBe('old 10');
      expect(shown[shown.length - 1]).toBe('new 19');
    });

    it('closes on Back and on Esc, back to the list, and stops polling', async () => {
      await openS1();
      expect(document.activeElement).toBe(q('staff-detail-close'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(q('staff-detail').hidden).toBe(true);
      expect(panel.isOpen()).toBe(true);
      const reads = api.details.length;
      await tick(3_000);
      expect(api.details.length).toBe(reads);
      q('staff-card-s-2').click();
      await flush();
      expect(q('staff-detail-title').textContent).toBe('Reviewer on #231');
      q('staff-detail-close').click();
      expect(q('staff-detail').hidden).toBe(true);
    });

    it('shows an error for a member that is gone', async () => {
      panel.open();
      await flush();
      api.working = api.working.filter((x) => x.id !== 's-1');
      q('staff-card-s-1').click();
      await flush();
      expect(q('staff-detail-error').textContent).toBe('Could not load s-1: s-1 is not on the staff board');
    });
  });

  it('closes on Esc and on Close', async () => {
    panel.open();
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.isOpen()).toBe(false);
    panel.open();
    q('staff-close').click();
    expect(panel.isOpen()).toBe(false);
  });

  it('works against the fixture crew', async () => {
    panel.destroy();
    let clock = NOW;
    const fixture = new FixtureStaffApi(clock, () => clock);
    panel = mountStaffPanel(root, fixture, { now: () => now });
    panel.open();
    await flush();
    expect(q('staff-counts').textContent).toBe('9 tickets: 1 planner · 1 plan reviewer · 4 workers · 1 reviewer · 1 critic · 1 qa');
    q('staff-card-s-102').click();
    await flush();
    const count = all('staff-line').length;
    clock += 2_000;
    await tick(1_500);
    expect(all('staff-line').length).toBe(count + 1);
  });
});
