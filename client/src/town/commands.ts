import type { WorldEvent } from '@world/types';
import type { WorldStore } from '../data/store';
import type { BoardColumnId, BoardData } from '../data/board-api';

/** Where in the town a ticket belongs while it sits in a board column. */
export type TownLocation = 'hq' | 'factory' | 'review-press' | 'parking' | 'warehouse' | 'airfield';

export const COLUMN_LOCATIONS: Record<BoardColumnId, TownLocation> = {
  ideas: 'hq',
  backlog: 'hq',
  planning: 'hq',
  'plan-review': 'hq',
  'in-progress': 'factory',
  review: 'review-press',
  'critic-review': 'review-press',
  qa: 'review-press',
  'needs-you': 'hq',
  parked: 'parking',
  shipped: 'warehouse',
  warehouse: 'warehouse',
  'github-sync': 'airfield',
};

/** What the town is told to do; replay, live and the board snapshot all speak this. */
export type SceneCommand =
  | { type: 'apply-event'; event: WorldEvent }
  | { type: 'place-ticket'; ticket: number; column: BoardColumnId; location: TownLocation };

/** The one event-to-scene-command mapper: replay and the live stream both go through it. */
export function eventToCommands(event: WorldEvent): SceneCommand[] {
  return [{ type: 'apply-event', event }];
}

/** Puts every ticket on the board at its column's location. */
export function boardToCommands(board: BoardData): SceneCommand[] {
  const commands: SceneCommand[] = [];
  for (const column of board.columns) {
    for (const card of column.items) {
      commands.push({ type: 'place-ticket', ticket: card.number, column: column.id, location: COLUMN_LOCATIONS[column.id] });
    }
  }
  return commands;
}

/** Applies commands to the store; ticket placements go to `onPlace` (the store has no tickets). */
export function runCommands(
  commands: readonly SceneCommand[],
  store: WorldStore,
  onPlace?: (command: Extract<SceneCommand, { type: 'place-ticket' }>) => void,
): void {
  for (const c of commands) {
    if (c.type === 'apply-event') store.applyEvent(c.event);
    else onPlace?.(c);
  }
}
