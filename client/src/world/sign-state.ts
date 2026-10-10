/**
 * Status signs: pure mapping from factory state to what a sign says, kept
 * apart from rendering so it can be unit-tested.
 */

import type { Agent, Factory } from '@world/types';
import type { RoomName } from './greybox/factory';
import type { LineState } from './line-stage';
import { GE } from './palette';
import type { PillState } from './nameplate';

export type SignKind = 'idle' | 'working' | 'needs-you' | 'closed' | 'lunch' | 'stalled';

export interface SignState {
  kind: SignKind;
  text: string;
  stateColor: number;
  /** A small plate in the sign's corner, e.g. the round badge `R2`; `warn` draws it highlighted. */
  badge?: { text: string; warn: boolean };
}

const COLOR: Record<SignKind, number> = {
  idle: GE.dim,
  working: GE.inkSoft,
  'needs-you': GE.needsYou,
  closed: GE.dim,
  lunch: GE.dim,
  stalled: GE.dim,
};

const TEXT: Record<SignKind, string> = {
  idle: 'Idle',
  working: 'Working',
  'needs-you': 'Needs you',
  closed: 'Closed',
  lunch: 'Out for lunch',
  stalled: 'Stalled',
};

const sign = (kind: SignKind, text = TEXT[kind]): SignState => ({
  kind,
  text,
  stateColor: COLOR[kind],
});

const ROOM_ACTIVITY: Partial<Record<RoomName, Agent['activity']>> = {
  assembly: 'working',
  print: 'compacting',
  qa: 'reviewing',
};

const withIssue = (a: Agent | undefined): string =>
  a?.currentIssue != null ? `Working on #${a.currentIssue}` : 'Working';

/** What a factory room's sign says: needs-you first, then closed, then what the room is doing. */
export function roomSignState(
  factory: Pick<Factory, 'isOpen' | 'zones' | 'dockQueue' | 'needsYou'>,
  room: RoomName,
): SignState {
  if ((factory.needsYou ?? []).length > 0) return sign('needs-you');
  if (!factory.isOpen) return sign('closed');
  const agents = factory.zones.flatMap((z) => z.agents);
  if (room === 'dock') {
    const n = factory.dockQueue.length;
    return n > 0 ? sign('working', `${n} PR${n === 1 ? '' : 's'} waiting`) : sign('idle');
  }
  if (room === 'office') {
    const busy = agents.find((a) => a.activity !== 'idle') ?? agents[0];
    return busy ? sign('working', withIssue(busy)) : sign('idle');
  }
  const doing = agents.find((a) => a.activity === ROOM_ACTIVITY[room]);
  return doing ? sign('working', withIssue(doing)) : sign('idle');
}

/** The nameplate pill state for a sign kind: a closed factory is idle; stalled comes from the factory's own nameplate. */
export function pillStateOf(kind: SignKind): PillState {
  switch (kind) {
    case 'working':
      return 'running';
    case 'lunch':
      return 'lunch-break';
    case 'needs-you':
      return 'needs-you';
    default:
      return 'idle';
  }
}

/** A production line's sign: "#248 Building" while it holds a ticket, a dimmed "Idle" otherwise. */
export function lineSignState(line: LineState | null): SignState {
  if (line?.issue == null || !line.stage) return sign('idle');
  if (line.stalled) return sign('stalled', `#${line.issue} Stalled`);
  const state = sign('working', `#${line.issue} ${line.stage}`);
  return line.round !== null ? { ...state, badge: { text: `R${line.round}`, warn: line.roundWarning } } : state;
}

/** What the HQ sign says: needs-you when any item waits on the owner, then "Out for lunch" during the break, else working or idle. */
export function hqSignState(factories: readonly Pick<Factory, 'zones' | 'needsYou'>[], lunch = false): SignState {
  if (factories.some((f) => (f.needsYou ?? []).length > 0)) return sign('needs-you');
  if (lunch) return sign('lunch');
  const busy = factories.some((f) =>
    f.zones.some((z) => z.agents.some((a) => a.activity !== 'idle')),
  );
  return busy ? sign('working') : sign('idle');
}
