/**
 * The HQ waiting lane, pure state: tickets the file-overlap scheduler holds back, in the order
 * they were held. Only the first few cars are drawn; the rest still count. No three.js in here.
 */

/** Cars drawn in the lane; further held tickets are counted but not drawn. */
export const HELD_LANE_CAP = 5;

export interface HeldTicket {
  ticket: number;
  blocker: number;
}

export interface HeldLaneView {
  /** Tickets drawn as cars, front of the lane first. */
  cars: readonly HeldTicket[];
  /** Held tickets beyond the cap. */
  overflow: number;
}

export function heldLaneView(held: readonly HeldTicket[]): HeldLaneView {
  return { cars: held.slice(0, HELD_LANE_CAP), overflow: Math.max(0, held.length - HELD_LANE_CAP) };
}
