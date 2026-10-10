/**
 * A replay fixture for the cooldown marker: board reads in which one ticket enters failure
 * cooldown and then leaves it. `at` is ms after the start; feed each frame's board to the
 * town (`setBoard`) once the clock reaches it.
 */
import type { BoardData } from '../data/board-api';

export const COOLDOWN_REPLAY_ISSUE = 77;
/** Cooldown length in the fixture: the 30-minute failure cooldown. */
export const COOLDOWN_REPLAY_MS = 30 * 60_000;

export function cooldownBoard(coolingUntil: number | undefined): BoardData {
  return {
    columns: [
      {
        id: 'backlog',
        title: 'Backlog',
        items: [
          {
            number: COOLDOWN_REPLAY_ISSUE,
            title: 'A ticket that failed',
            labels: [],
            column: 'backlog',
            updatedAt: 0,
            source: 'owner',
            ...(coolingUntil === undefined ? {} : { coolingUntil }),
          },
        ],
      },
    ],
    warehouse: 0,
    nextDeparture: null,
    flightMinutes: null,
    flights: [],
  };
}

/** Frames from `start` (epoch ms): idle, cooling for 30 minutes, then back to idle. */
export function cooldownReplay(start: number): Array<{ at: number; board: BoardData }> {
  return [
    { at: 0, board: cooldownBoard(undefined) },
    { at: 1_000, board: cooldownBoard(start + 1_000 + COOLDOWN_REPLAY_MS) },
    { at: 1_000 + COOLDOWN_REPLAY_MS, board: cooldownBoard(undefined) },
  ];
}
