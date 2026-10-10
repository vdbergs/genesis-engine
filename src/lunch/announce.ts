/**
 * Lunch break announcements. `startLunch` is the single start path: the CEO tick, the console's
 * drain button and `genesis lunch` all call it. It tells the owner (chat, event feed, board
 * notice, notification), saves the lunch state for after the restart, then requests the drain.
 * After the restart `postBackFromLunch` says what went live, or that the restart rolled back.
 */
import type { ChatStore } from '../ceo/chat.js';
import type { GenesisConfig } from '../config/types.js';
import type { Event } from '../events/types.js';
import type { Notifier } from '../notify/types.js';
import type { ModelProvider } from '../providers/types.js';
import { clearDrain, isDraining, requestDrain } from '../run/drain.js';
import type { ReviewStore } from '../review/store.js';
import type { LunchBreakStore, LunchOutcome, LunchTrigger } from './record.js';
import { LunchStateStore } from './state.js';

export interface LunchDeps {
  stateDir: string;
  factory: string;
  chat: ChatStore;
  events: { record(event: Event): void };
  notifier: Notifier;
  /** Files the board notice; without a board the other channels still carry the message. */
  reviews?: ReviewStore;
  /** Writes the announcement; without them, or when the call fails, the template is used. */
  provider?: ModelProvider;
  config?: Pick<GenesisConfig, 'roles'>;
  /** The tickets whose changes wait for the restart; unknown to an owner-started break from the CLI. */
  tickets?: () => Promise<number[]>;
  /** A ticket's title, for the back-from-lunch message. */
  titleOf?: (ticket: number) => string | undefined;
  /** The short commit this orchestrator was built from, for the back-from-lunch message. */
  commit?: () => string;
  /** The commit the web view reports on /api/health; undefined when it cannot be reached. */
  viewCommit?: () => Promise<string | undefined>;
  /** Records each break for `genesis check`; without it, or when it fails, the break still runs. */
  breaks?: LunchBreakStore;
  now?: () => number;
  log?: (line: string) => void;
}

const MAX_ANNOUNCEMENT_LENGTH = 600;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The announcement when the model writes none. */
export function lunchTemplate(reason: string, count: number): string {
  const waiting = count > 0 ? ` ${count} change${count === 1 ? ' is' : 's are'} waiting to go live.` : '';
  return (
    `I am taking a lunch break: ${reason}.${waiting} Running tickets finish and nothing new starts, ` +
    'then I restart on the new build and tell you what went live.'
  );
}

async function writeAnnouncement(deps: LunchDeps, reason: string, count: number): Promise<string> {
  const template = lunchTemplate(reason, count);
  const role = deps.config?.roles.ceo_chat;
  if (!deps.provider || !role) return template;
  try {
    const response = await deps.provider.complete({
      caller: 'ceo',
      model: role.model,
      effort: role.effort ?? 'low',
      prompt:
        'You are the CEO of a software factory. Tell the owner in two or three short sentences that you are ' +
        `taking a lunch break to restart on the new build. Reason: ${reason}. Changes waiting: ${count}. ` +
        'Running tickets finish first, nothing new starts. Plain text, no markdown, no greeting.',
    });
    const text = response.text.trim().slice(0, MAX_ANNOUNCEMENT_LENGTH);
    return text || template;
  } catch (error) {
    (deps.log ?? console.log)(`CEO: lunch announcement fell back to the template: ${message(error)}`);
    return template;
  }
}

/** Says `text` in the chat and as a notification. Each channel fails alone. */
async function say(deps: LunchDeps, text: string, at: number): Promise<void> {
  const log = deps.log ?? console.log;
  try {
    deps.chat.append([{ role: 'assistant', content: text, timestamp: at }]);
  } catch (error) {
    log(`CEO: chat post failed: ${message(error)}`);
  }
  try {
    await deps.notifier.send({ type: 'ceo_notice', text });
  } catch (error) {
    log(`CEO: notify failed: ${message(error)}`);
  }
}

/**
 * Announces a lunch break and requests the drain. Returns false, posting nothing, when a drain is
 * already under way (so the tick, the console and the CLI cannot announce twice).
 */
export async function startLunch(deps: LunchDeps, reason: string, trigger: LunchTrigger = 'ceo'): Promise<boolean> {
  if (isDraining(deps.stateDir)) return false;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console.log;
  let tickets: number[] = [];
  try {
    tickets = (await deps.tickets?.()) ?? [];
  } catch (error) {
    log(`CEO: could not list the waiting tickets: ${message(error)}`);
  }
  const announcement = await writeAnnouncement(deps, reason, tickets.length);
  const startedAt = now();

  await say(deps, announcement, startedAt);
  try {
    deps.events.record({ kind: 'lunch_started', factory: deps.factory, reason, tickets, timestamp: startedAt });
  } catch (error) {
    log(`CEO: lunch event failed: ${message(error)}`);
  }
  try {
    deps.reviews?.create({
      fromRole: 'ceo',
      fromModel: 'ceo',
      title: 'Lunch break',
      question: announcement,
    });
  } catch (error) {
    log(`CEO: lunch board notice failed: ${message(error)}`);
  }

  let breakId: number | undefined;
  try {
    breakId = deps.breaks?.start(startedAt, trigger);
  } catch (error) {
    log(`CEO: lunch record failed: ${message(error)}`);
  }
  new LunchStateStore(deps.stateDir).write({ startedAt, reason, tickets, announcement, breakId });
  requestDrain(deps.stateDir, now);
  return true;
}

/** Closes the break's record; a failing store never blocks the break. */
function finishRecord(deps: Pick<LunchDeps, 'breaks' | 'log'>, id: number | undefined, at: number, outcome: LunchOutcome): void {
  if (id === undefined) return;
  try {
    deps.breaks?.finish(id, at, outcome);
  } catch (error) {
    (deps.log ?? console.log)(`CEO: lunch record failed: ${message(error)}`);
  }
}

/** Cancels a lunch break that has not restarted yet: takes new work again and forgets the lunch. */
export function cancelLunch(deps: Pick<LunchDeps, 'stateDir' | 'breaks' | 'now' | 'log'>): void {
  if (isDraining(deps.stateDir)) {
    const store = new LunchStateStore(deps.stateDir);
    finishRecord(deps, store.read()?.breakId, (deps.now ?? Date.now)(), 'aborted');
    store.clear();
  }
  clearDrain(deps.stateDir);
}

/**
 * After the restart: says what went live from the saved lunch state, or that the restart rolled
 * back. Posts at most once per outcome, marking the state first-thing so a crash loop cannot
 * repeat it. Returns true when something was posted.
 */
export async function postBackFromLunch(deps: LunchDeps): Promise<boolean> {
  const store = new LunchStateStore(deps.stateDir);
  const state = store.read();
  if (!state) return false;
  const at = (deps.now ?? Date.now)();

  if (state.result === 'rolled-back') {
    if (state.rollbackPostedAt !== undefined) return false;
    store.update({ rollbackPostedAt: at, backPostedAt: state.backPostedAt ?? at });
    finishRecord(deps, state.breakId, at, 'rolled-back');
    const failure = state.failure ? ` ${state.failure}` : '';
    await say(
      deps,
      `Back from lunch, but the restart failed and I rolled back to the previous build, so the waiting changes are not live.${failure}`,
      at,
    );
    return true;
  }

  if (state.backPostedAt !== undefined) return false;
  store.update({ backPostedAt: at });
  finishRecord(deps, state.breakId, at, 'restarted');
  const lines = state.tickets.map((ticket) => {
    const title = deps.titleOf?.(ticket);
    return title ? `#${ticket} ${title}` : `#${ticket}`;
  });
  const live = await liveCommit(deps);
  await say(
    deps,
    (lines.length
      ? `Back from lunch. Live on the new build: ${lines.join('; ')}.`
      : 'Back from lunch. The new build is running.') + live,
    at,
  );
  return true;
}

/** " Live commit abc1234 (orchestrator and view)", or both commits when they differ; "" when unknown. */
async function liveCommit(deps: LunchDeps): Promise<string> {
  let orchestrator: string | undefined;
  let view: string | undefined;
  try {
    orchestrator = deps.commit?.();
    view = await deps.viewCommit?.();
  } catch (error) {
    (deps.log ?? console.log)(`CEO: could not read the live commit: ${message(error)}`);
  }
  if (!orchestrator) return view ? ` Live commit ${view} (view).` : '';
  if (!view) return ` Live commit ${orchestrator} (orchestrator).`;
  return orchestrator === view
    ? ` Live commit ${orchestrator} (orchestrator and view).`
    : ` Live commits: orchestrator ${orchestrator}, view ${view}.`;
}
