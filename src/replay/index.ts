/**
 * Replay: read a recording made with `genesis run --record <file>` and send its events, in
 * order and at the recorded pace (divided by a speed), to a sink. `genesis serve --replay`
 * feeds the sink into the same WebSocket channel the live event log uses.
 *
 * A recording is JSONL, one `{t, event}` per line: `t` is the event's own timestamp (epoch ms).
 */

import { readFileSync } from 'node:fs';
import type { Event } from '../events/types.js';

/** One line of a recording. */
export interface RecordedEvent {
  t: number;
  event: Event;
}

/** Speeds `--speed` accepts. */
export const REPLAY_SPEEDS = [1, 10, 60] as const;

/** Read a recording; a malformed line is skipped with a warning. Throws if the file can't be read. */
export function readRecording(file: string): RecordedEvent[] {
  const recorded: RecordedEvent[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as Partial<RecordedEvent>;
      if (typeof parsed.t !== 'number' || !Number.isFinite(parsed.t) || typeof parsed.event?.kind !== 'string') {
        throw new Error('not a {t, event} record');
      }
      recorded.push({ t: parsed.t, event: parsed.event });
    } catch {
      console.warn(`Skipped malformed recording line in ${file}: ${line.substring(0, 100)}`);
    }
  }
  return recorded;
}

/** Parse `--speed`: 1, 10 or 60. Throws on anything else. */
export function parseSpeed(raw: string | undefined): number {
  if (raw === undefined) return 1;
  const speed = Number(raw.replace(/x$/i, ''));
  if (!(REPLAY_SPEEDS as readonly number[]).includes(speed)) {
    throw new Error(`--speed must be one of ${REPLAY_SPEEDS.join(', ')}, got "${raw}"`);
  }
  return speed;
}

export interface PlayOptions {
  /** Playback speed; 2 plays the recording in half the time. Defaults to 1. */
  speed?: number;
  /** Waits between events (ms); injectable so tests need no real time. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends a recording's events to a sink, waiting the recorded gap (divided by the speed) between them. */
export class ReplaySource {
  private stopped = false;

  constructor(private readonly recorded: RecordedEvent[]) {}

  /** The events, in file order. */
  events(): Event[] {
    return this.recorded.map((r) => r.event);
  }

  /** Stop a running `play` before its next event. */
  stop(): void {
    this.stopped = true;
  }

  /** Emit every event unmodified, in file order; resolves after the last one (or after `stop`). */
  async play(sink: (event: Event) => void, options: PlayOptions = {}): Promise<void> {
    const speed = options.speed ?? 1;
    const sleep = options.sleep ?? realSleep;
    if (!(speed > 0)) throw new Error('speed must be positive');
    let previous: number | undefined;
    for (const { t, event } of this.recorded) {
      if (previous !== undefined) {
        const gap = (t - previous) / speed;
        if (gap > 0) await sleep(gap);
      }
      if (this.stopped) return;
      previous = t;
      sink(event);
    }
  }
}
