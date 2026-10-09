// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import type { WorldCommand } from '@world/commands';
import { busySnapshot } from '@world/fixtures';
import type { CommandSink } from './controls';
import { mountHqPanel } from './hq-panel';
import { mountProposalsPanel } from './proposals-panel';
import { WorldStore } from '../data/store';
import type { BoardApi, BoardMoveTarget, BoardOutcome } from '../data';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('CEO proposals panel', () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
    store.applySnapshot(busySnapshot);
  });

  const items = (): HTMLElement[] => [
    ...root.querySelectorAll<HTMLElement>('[data-testid="proposal"]'),
  ];
  const button = (item: HTMLElement, id: string): HTMLButtonElement =>
    item.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;

  it('the count on the HQ button follows the snapshot', () => {
    mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
    const btn = root.querySelector('[data-testid="hq-proposals"]')!;
    expect(btn.textContent).toBe('CEO proposals (2)');
    store.applySnapshot({ ...busySnapshot, proposals: busySnapshot.proposals!.slice(1) });
    expect(btn.textContent).toBe('CEO proposals (1)');
    store.applySnapshot({ ...busySnapshot, proposals: undefined });
    expect(btn.textContent).toBe('CEO proposals (0)');
  });

  it('lists title, why and collapsed bullets', () => {
    mountProposalsPanel(root, store, { send: async () => ({}) });
    const [first] = items();
    expect(first!.textContent).toContain(busySnapshot.proposals![0]!.title);
    expect(first!.textContent).toContain(busySnapshot.proposals![0]!.why);
    const details = first!.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(busySnapshot.proposals![0]!.build[0]);
    expect(details.textContent).toContain(busySnapshot.proposals![0]!.acceptance[0]);
  });

  it('approve sends the command and removes the item', async () => {
    const sent: WorldCommand[] = [];
    mountProposalsPanel(root, store, {
      send: async (c) => {
        sent.push(c);
        return { ok: true, events: [] };
      },
    });
    button(items()[0]!, 'proposal-approve').click();
    await flush();
    expect(sent).toEqual([{ type: 'ceo.approve', proposalId: 'prop-1' }]);
    expect(items()).toHaveLength(1);
  });

  it('reject sends the optional reason', async () => {
    const sent: WorldCommand[] = [];
    mountProposalsPanel(root, store, {
      send: async (c) => {
        sent.push(c);
        return { ok: true, events: [] };
      },
    });
    const item = items()[1]!;
    item.querySelector<HTMLInputElement>('[data-testid="proposal-reason"]')!.value = ' too big ';
    button(item, 'proposal-reject').click();
    await flush();
    expect(sent).toEqual([{ type: 'ceo.reject', proposalId: 'prop-2', reason: 'too big' }]);
    expect(items()).toHaveLength(1);
  });

  it('a failed command keeps the item and shows the error', async () => {
    const send: CommandSink['send'] = async () => {
      throw new Error('ceo.approve: proposal_not_pending');
    };
    mountProposalsPanel(root, store, { send });
    const item = items()[0]!;
    button(item, 'proposal-approve').click();
    await flush();
    expect(items()).toHaveLength(2);
    expect(item.querySelector('[data-testid="proposal-error"]')!.textContent).toBe(
      'ceo.approve: proposal_not_pending',
    );
    expect(button(item, 'proposal-approve').disabled).toBe(false);
  });

  it('lists tickets filed automatically today, and Reject moves one to rejected', async () => {
    const auto = { id: 'prop-9', title: 'Add parser tests', why: 'coverage', buildCount: 0, build: [], acceptance: [], issue: 42 };
    store.applySnapshot({ ...busySnapshot, autoFiled: [auto] });
    const moves: Array<[number, BoardMoveTarget]> = [];
    const board = {
      move: async (n: number, to: BoardMoveTarget) => {
        moves.push([n, to]);
        return { ok: true, ticket: {} } as BoardOutcome;
      },
    } as unknown as BoardApi;
    mountProposalsPanel(root, store, { send: async () => ({}) }, board);
    const head = root.querySelector<HTMLElement>('[data-testid="proposals-auto-head"]')!;
    expect(head.hidden).toBe(false);
    expect(head.textContent).toBe('Filed automatically today');
    const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-testid="proposal-auto"]')];
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain('#42 Add parser tests');
    button(rows()[0]!, 'proposal-auto-reject').click();
    await flush();
    expect(moves).toEqual([[42, 'rejected']]);
    expect(rows()).toHaveLength(0);
    expect(head.hidden).toBe(true);
  });
});
