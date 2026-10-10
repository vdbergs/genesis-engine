/**
 * Failure cooldowns, pure state: tickets the board lists with a cooldown end time still ahead,
 * minus the ones the owner has retried since. No three.js in here.
 */
import type { BoardData } from '../data/board-api';

export interface CooldownMarker {
  issue: number;
  /** Whole minutes left, rounded up (the board's cooling line counts the same way). */
  minutesLeft: number;
}

/** Cooldown markers for every ticket still cooling at `now` (epoch ms) that is not in `retried`. */
export function cooldownMarkers(board: BoardData | null, retried: ReadonlySet<number>, now: number): CooldownMarker[] {
  const markers: CooldownMarker[] = [];
  for (const column of board?.columns ?? []) {
    for (const card of column.items) {
      if (card.coolingUntil === undefined || card.coolingUntil <= now || retried.has(card.number)) continue;
      markers.push({ issue: card.number, minutesLeft: Math.ceil((card.coolingUntil - now) / 60_000) });
    }
  }
  return markers;
}
