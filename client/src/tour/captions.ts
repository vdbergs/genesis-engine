import type { Mechanic, TourStep } from './tour';

/** What the owner sees for each mechanic's step, in plain words. */
const MECHANIC_CAPTIONS: Record<Mechanic, string> = {
  work: 'A ticket is picked',
  review: 'The ticket goes to review',
  rescue: 'A rescue engineer comes to help',
  cleaning: 'The crew tidies the line',
  'needs-you': 'A ticket needs you',
  limits: 'The fuel limit is reached',
  shipped: 'A ticket is merged and waits in the warehouse',
  flight: 'The plane leaves',
  checks: 'Checks fill the bays and queue outside',
  drain: 'The gate closes while a ticket finishes',
  'gate-hold': 'A ticket is held at the gate',
  'round-3': 'Tests fail and go back to the line',
  headroom: 'Headroom goes down, then comes back',
  laya: 'Laya decides locally, or falls back to the cloud',
  'stop-sign': 'Two cars reach a stop sign: one waits, the other crosses, then it goes',
  walker: 'A worker walks from HQ to the factory along the streets',
  'skipped-flight': 'The flight is skipped, nothing to ship: the plane stays parked',
  'restart-due': "Genesis's own code changed: a restart is due at HQ",
  'owner-review': 'A line waits for you to answer a review request',
  cooldown: 'A failed ticket waits out its cooldown: the hourglass',
  stalled: 'A line stalls with no progress, then resumes',
};

/** Shown before the first step plays. */
export const START_CAPTION = 'The tour is about to start';
/** Shown once the last step has played and the plane is away. */
export const END_CAPTION = 'That was every mechanic. Sign off the greybox?';

/** The caption for a step; set-up and clean-up steps (no tag) just say the world moves on. */
export function stepCaption(step: TourStep): string {
  return step.tag ? MECHANIC_CAPTIONS[step.tag] : 'The town carries on';
}
