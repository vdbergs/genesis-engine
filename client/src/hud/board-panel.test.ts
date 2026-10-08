// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixtureBoardApi, type BoardApi } from '../data';
import { countdownText, formatCountdown, mountBoardPanel, shortLabel, type BoardPanel } from './board-panel';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

describe('board panel helpers', () => {
  it('formats the countdown', () => {
    expect(formatCountdown(12 * 60_000 + 34_000)).toBe('12:34');
    expect(formatCountdown(3_723_000)).toBe('1:02:03');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(countdownText(null, 0)).toBe('No flight scheduled');
    expect(countdownText(1000, 2000)).toBe('Flight boarding now');
    expect(countdownText(65_000, 0)).toBe('Next flight in 1:05');
  });

  it('shortens labels for chips', () => {
    expect(shortLabel('genesis:working')).toBe('working');
    expect(shortLabel('bug')).toBe('bug');
  });
});

describe('mountBoardPanel', () => {
  let root: HTMLElement;
  let panel: BoardPanel;
  let api: FixtureBoardApi;
  let now: number;

  const q = <T extends Element = HTMLElement>(testid: string): T => root.querySelector(`[data-testid="${testid}"]`) as T;
  const laneTitles = (id: string): string[] =>
    [...root.querySelectorAll(`[data-testid="board-lane-${id}"] .ge-board-card-title`)].map((n) => n.textContent ?? '');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    now = 1_000_000;
    root = document.createElement('div');
    document.body.append(root);
    api = new FixtureBoardApi(now);
    panel = mountBoardPanel(root, api, { now: () => now });
  });

  afterEach(() => {
    panel.destroy();
    root.remove();
    vi.useRealTimers();
  });

  it('opens as a dialog with every column as a lane, the warehouse and the countdown', async () => {
    expect(q('board-panel').hidden).toBe(true);
    panel.open();
    await flush();
    expect(q('board-panel').hidden).toBe(false);
    expect(q('board-panel').getAttribute('role')).toBe('dialog');
    const lanes = [...root.querySelectorAll('.ge-board-lane')].map((l) => (l as HTMLElement).dataset.column);
    expect(lanes).toEqual([
      'ideas',
      'backlog',
      'planning',
      'plan-review',
      'in-progress',
      'review',
      'critic-review',
      'needs-you',
      'parked',
      'shipped',
      'warehouse',
      'github-sync',
    ]);
    expect(laneTitles('review')).toEqual(['#231 CI: time the test step out']);
    expect(laneTitles('critic-review')).toEqual(['#229 Headroom: fail closed when the proxy is down', '#227 CEO: skip work already done']);
    expect(laneTitles('warehouse')).toEqual(['#220 Switch-over: the factory runs itself']);
    expect(q('board-warehouse').textContent).toBe('Waiting for GitHub: 2');
    expect(q('board-countdown').textContent).toBe('Next flight in 12:34');
    expect(q('board-last-flight').textContent).toBe('Last flight #7: shipped');

    now += 4_000;
    vi.advanceTimersByTime(1000);
    expect(q('board-countdown').textContent).toBe('Next flight in 12:30');
  });

  it('shows short label chips, leaving out the ones the lane already says', async () => {
    panel.open();
    await flush();
    const chips = [...q('board-card-233').querySelectorAll('[data-testid="board-chip"]')].map((c) => c.textContent);
    expect(chips).toEqual(['client']);
  });

  it('marks a card past the critic as merging', async () => {
    panel.open();
    await flush();
    expect(q('board-card-227').querySelector('[data-testid="board-merging"]')?.textContent).toBe('merging');
    expect(q('board-card-229').querySelector('[data-testid="board-merging"]')).toBeNull();
  });

  it('switches lanes with the column tabs', async () => {
    panel.open();
    await flush();
    expect(q('board-tab-ideas').getAttribute('aria-selected')).toBe('true');
    expect(q('board-lane-ideas').dataset.active).toBe('true');
    q('board-tab-review').click();
    expect(q('board-tab-review').getAttribute('aria-selected')).toBe('true');
    expect(q('board-lane-review').dataset.active).toBe('true');
    expect(q('board-lane-ideas').dataset.active).toBe('false');
    q('board-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(q('board-lane-critic-review').dataset.active).toBe('true');
  });

  it("opens a card's detail with its body and notes in order, as plain text", async () => {
    panel.open();
    await flush();
    q('board-card-231').click();
    await flush();
    expect(q('board-detail').hidden).toBe(false);
    expect(q('board-detail-title').textContent).toBe('#231 CI: time the test step out');
    expect(q('board-detail-body').textContent).toBe('A hung test keeps CI busy for six hours.');
    const notes = [...root.querySelectorAll('[data-testid="board-comment"]')].map(
      (c) => `${c.querySelector('[data-testid="board-comment-author"]')!.textContent}: ${c.querySelector('[data-testid="board-comment-body"]')!.textContent}`,
    );
    expect(notes).toEqual(['reviewer: Looks right. The timeout matches the slowest run.', 'critic: • Add a test for the timeout\n• Log what kept the run alive']);
    // Review is the factory's: the owner's moves are not offered there.
    expect(q('board-detail-actions').hidden).toBe(true);
    q('board-detail-close').click();
    expect(q('board-detail').hidden).toBe(true);
    expect(q('board-panel').hidden).toBe(false);
  });

  it('adds an idea and a backlog ticket, and shows an error inline', async () => {
    panel.open();
    await flush();
    q('board-add-idea').click();
    await flush();
    expect(q('board-add-error').textContent).toBe('Give the ticket a title first.');

    q<HTMLInputElement>('board-add-title').value = 'Night shift';
    q<HTMLTextAreaElement>('board-add-body').value = 'Overnight runs';
    q('board-add-idea').click();
    await flush();
    expect(q('board-add-error').textContent).toBe('');
    expect(laneTitles('ideas')[0]).toBe('#241 Night shift');
    expect(q<HTMLInputElement>('board-add-title').value).toBe('');
    expect((await api.ticket(241)).body).toBe('Overnight runs');

    q<HTMLInputElement>('board-add-title').value = 'Fix it';
    q('board-add-backlog').click();
    await flush();
    expect(laneTitles('backlog')[0]).toBe('#242 Fix it');
    expect(q('board-tab-backlog').getAttribute('aria-selected')).toBe('true');

    const refusing: BoardApi = { ...api, board: () => api.board(), ticket: (n) => api.ticket(n), move: (n, t) => api.move(n, t), add: () => Promise.resolve({ ok: false, error: 'title is longer than 200 characters' }) };
    panel.destroy();
    panel = mountBoardPanel(root, refusing, { now: () => now });
    panel.open();
    await flush();
    q<HTMLInputElement>('board-add-title').value = 'x';
    q('board-add-backlog').click();
    await flush();
    expect(q('board-add-error').textContent).toBe('title is longer than 200 characters');
  });

  it('moves a ticket to the backlog, parks it, and rejects it after a confirm', async () => {
    panel.open();
    await flush();
    q('board-card-240').click();
    await flush();
    expect(q('board-move-backlog').hidden).toBe(false);
    q('board-move-backlog').click();
    await flush();
    expect(laneTitles('backlog')).toContain('#240 Night shift: run overnight when the weekly budget allows');
    expect(q('board-move-backlog').hidden).toBe(true);

    q('board-move-parked').click();
    await flush();
    expect(laneTitles('parked')).toContain('#240 Night shift: run overnight when the weekly budget allows');

    q('board-move-rejected').click();
    expect(q('board-reject-confirm').hidden).toBe(false);
    q('board-reject-no').click();
    expect(q('board-reject-confirm').hidden).toBe(true);
    q('board-move-rejected').click();
    q('board-reject-yes').click();
    await flush();
    expect(q('board-detail').hidden).toBe(true);
    expect(root.querySelector('[data-testid="board-card-240"]')).toBeNull();
  });

  it('shows a move error inline in the detail', async () => {
    const failing: BoardApi = {
      board: () => api.board(),
      ticket: (n) => api.ticket(n),
      add: (r) => api.add(r),
      move: () => Promise.reject(new Error('offline')),
    };
    panel.destroy();
    panel = mountBoardPanel(root, failing, { now: () => now });
    panel.open();
    await flush();
    q('board-card-236').click();
    await flush();
    q('board-move-parked').click();
    await flush();
    expect(q('board-detail-error').textContent).toBe('Could not reach the server: offline');
  });

  it('shows a load error, and No flight scheduled without a departure', async () => {
    const empty: BoardApi = {
      board: vi.fn().mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue({ columns: [], warehouse: 0, nextDeparture: null, flightMinutes: null, flights: [] }),
      ticket: (n) => api.ticket(n),
      add: (r) => api.add(r),
      move: (n, t) => api.move(n, t),
    };
    panel.destroy();
    panel = mountBoardPanel(root, empty, { now: () => now });
    panel.open();
    await flush();
    expect(q('board-error').textContent).toBe('Could not load the board: HTTP 500');
    panel.close();
    panel.open();
    await flush();
    expect(q('board-error').textContent).toBe('');
    expect(q('board-countdown').textContent).toBe('No flight scheduled');
    expect(q('board-last-flight').textContent).toBe('No flights yet');
  });

  it('closes on Esc and on Close', async () => {
    panel.open();
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.isOpen()).toBe(false);
    panel.open();
    q('board-close').click();
    expect(panel.isOpen()).toBe(false);
  });
});
