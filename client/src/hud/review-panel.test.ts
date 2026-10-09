// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixtureReviewApi } from '../data';
import { mountReviewPanel, type ReviewPanel } from './review-panel';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

describe('mountReviewPanel', () => {
  let root: HTMLElement;
  let panel: ReviewPanel;
  let api: FixtureReviewApi;
  let counts: number[];

  const q = <T extends Element = HTMLElement>(testid: string): T => root.querySelector(`[data-testid="${testid}"]`) as T;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    api = new FixtureReviewApi(1_000_000);
    counts = [];
    panel = mountReviewPanel(root, api, { onCount: (n) => counts.push(n) });
  });

  afterEach(() => {
    panel.destroy();
    root.remove();
    vi.restoreAllMocks();
  });

  it('reports the open count and lists the requests newest first', async () => {
    panel.refresh();
    await flush();
    expect(counts.at(-1)).toBe(3);
    panel.open();
    await flush();
    expect(q('review-panel').hidden).toBe(false);
    expect([...root.querySelectorAll('[data-testid^="review-item-"]')].map((n) => (n as HTMLElement).dataset.testid)).toEqual([
      'review-item-3',
      'review-item-2',
      'review-item-1',
    ]);
    expect(q('review-tab-open').textContent).toBe('Open (3)');
  });

  it('shows an image inline and an HTML visual in an iframe without allow-scripts or allow-same-origin', async () => {
    panel.open();
    await flush();
    q('review-item-3').click();
    await flush();
    expect(q('review-detail').hidden).toBe(false);
    expect(q('review-detail-ticket').textContent).toBe('Ticket #233');
    expect(q('review-detail-question').textContent).toBe('Is the list too dense?');
    const img = q('review-visuals').querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/png/);
    expect(q('review-visuals').querySelector('iframe')).toBeNull();

    q('review-back').click();
    q('review-item-2').click();
    await flush();
    const frame = q('review-visuals').querySelector('iframe')!;
    expect(frame.hasAttribute('sandbox')).toBe(true);
    const sandbox = frame.getAttribute('sandbox')!;
    expect(sandbox).not.toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
    expect(frame.getAttribute('src')).toMatch(/^data:text\/html/);
    // Nothing from the visual is put into the page itself.
    expect(q('review-visuals').querySelector('h1, script')).toBeNull();
  });

  it('answering removes the request from the open list and the count', async () => {
    panel.open();
    await flush();
    q('review-item-3').click();
    await flush();
    q('review-changes').click();
    expect(q('review-detail-error').textContent).toContain('Say what to change');
    q<HTMLTextAreaElement>('review-note').value = 'Too dense';
    q('review-changes').click();
    await flush();
    expect(q('review-detail').hidden).toBe(true);
    expect(root.querySelector('[data-testid="review-item-3"]')).toBeNull();
    expect(counts.at(-1)).toBe(2);
    expect(q('review-tab-open').textContent).toBe('Open (2)');
  });

  it('the Archive tab lists answered requests read-only', async () => {
    await api.answer(1, 'approve');
    panel.open();
    await flush();
    q('review-tab-archive').click();
    await flush();
    expect(root.querySelector('[data-testid="review-item-1"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="review-item-2"]')).toBeNull();
    q('review-item-1').click();
    await flush();
    expect(q('review-answer').hidden).toBe(true);
    expect(q('review-detail-answer').textContent).toContain('Archived');
  });
});
