/** Live counts for the legend, read from the same state the town is drawn from. */
import type { Factory, Usage } from '@world/types';
import type { FlightView } from './flights';
import type { EntityType } from './entities';
import type { CommuterState } from './commuters';
import { isVisitor, type VisitState } from './visits';
import { atPress } from './review-press';
import { HELD_LANE_CAP, type HeldTicket } from './held-lane';
import type { CooldownMarker } from './cooldown';
import { MAX_CRATES } from './visuals';
import type { LineState } from './line-stage';
import { CHECK_BAYS, CHECK_QUEUE_CAP, type CheckBaysView } from './check-bays';

export interface LegendInput {
  factories: readonly Factory[];
  commuters: readonly CommuterState[];
  visits: readonly Pick<VisitState, 'kind'>[];
  flight: Pick<FlightView, 'crates' | 'planeCrates' | 'overflow' | 'grounded' | 'skipped' | 'planeVisible' | 'countdown'>;
  usage: Usage | null;
  checks: Pick<CheckBaysView, 'queue'>;
  /** HQ's drain gate is shut. */
  gateClosed?: boolean;
  /** The street, driveway and footpath strips the town shows; none before the layout arrives. */
  roads?: number;
  /** The production lines' states, for the round badges. */
  lines: readonly Pick<LineState, 'round' | 'roundWarning' | 'stalled'>[];
  /** Tickets the file-overlap scheduler holds at the gate. */
  held?: readonly HeldTicket[];
  /** A Headroom outage is open. */
  headroomDown?: boolean;
  /** A restart is due: the sign beside HQ's entrance shows. */
  restartDue?: boolean;
  /** Tickets in failure cooldown, for the hourglass markers. */
  cooldowns?: readonly CooldownMarker[];
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

export function legendCounts(input: LegendInput): Record<EntityType, number> {
  const { factories, flight, lines } = input;
  return {
    hq: 1,
    factory: factories.length,
    road: input.roads ?? 0,
    car: input.visits.filter((v) => v.kind === 'chief').length,
    worker: input.commuters.length,
    agent: sum(factories.map((f) => sum(f.zones.map((z) => z.agents.filter((a) => !isVisitor(a) && !atPress(a)).length)))),
    warehouse: 1,
    crate: flight.crates + flight.planeCrates,
    airstrip: 1,
    plane: flight.planeVisible ? 1 : 0,
    'check-bay': CHECK_BAYS,
    'check-queue': Math.min(input.checks.queue.length, CHECK_QUEUE_CAP),
    'laya-desk': 1,
    'laya-desk.local': 1,
    'laya-desk.fallback': 1,
    'qa-lab': 1,
    archive: 1,
    'art-room': 1,
    canteen: 1,
    'recycling-yard': 1,
    'review-crate': sum(factories.map((f) => Math.min(f.dockQueue.length, MAX_CRATES))),
    'marker.needs-you': factories.filter((f) => f.nameplate === 'needs-you').length,
    // The reason labels are sprites inside the marker mesh, not tagged pieces.
    'marker.needs-you.unknown': 0,
    'marker.needs-you.rounds-exhausted': 0,
    'marker.needs-you.approval': 0,
    'marker.needs-you.conflict': 0,
    'marker.needs-you.drift': 0,
    'marker.needs-you.owner-review': 0,
    // The badge is drawn on the line signs' canvas, not a tagged piece.
    'marker.round-badge': lines.filter((l) => l.round !== null).length,
    'marker.round-warning': lines.filter((l) => l.roundWarning).length,
    'marker.fuel-limit': input.usage ? 1 : 0,
    'marker.warehouse-overflow': flight.overflow > 0 ? 1 : 0,
    'marker.plane-grounded': flight.grounded ? 1 : 0,
    'marker.flight-skipped': flight.skipped ? 1 : 0,
    'marker.countdown': flight.countdown ? 1 : 0,
    'marker.held': Math.min(input.held?.length ?? 0, HELD_LANE_CAP),
    'marker.drain-gate': input.gateClosed ? 1 : 0,
    'marker.headroom-down': input.headroomDown ? 1 : 0,
    'marker.restart-due': input.restartDue ? 1 : 0,
    // The stalled plate is the line sign's own text and grey, not a tagged piece.
    'marker.stalled': lines.filter((l) => l.stalled).length,
    'marker.cooldown': input.cooldowns?.length ?? 0,
  };
}
