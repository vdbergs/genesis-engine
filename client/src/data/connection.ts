import type { WorldEvent } from '@world/types';
import type { WorldApi } from './api';
import type { WorldStore } from './store';

export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
/** While the socket is down the snapshot is polled this often, so the view keeps moving. */
export const POLL_MS = 4000;

/** 1 s, 2 s, 4 s ... capped at 30 s. */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_MIN_MS * 2 ** attempt, BACKOFF_MAX_MS);
}

export interface ConnectionOptions {
  /** Called instead of retrying if the very first attempt fails, e.g. to fall back to fixtures. */
  onInitialFailure?: () => void;
}

/**
 * Keeps the store in sync with a server: socket first (buffering events), then a
 * snapshot, then the buffered events newer than it. Any loss schedules a retry
 * with backoff, and every retry resyncs from a fresh snapshot.
 */
export class Connection {
  private attempt = 0;
  private everConnected = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disconnect: (() => void) | null = null;
  private poller: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly api: WorldApi,
    private readonly store: WorldStore,
    private readonly options: ConnectionOptions = {},
  ) {}

  start(): void {
    this.stopped = false;
    this.store.setConnection('reconnecting', 'server');
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.stopPolling();
    this.disconnect?.();
    this.disconnect = null;
  }

  private open(): void {
    this.timer = null;
    let synced = false;
    let lost = false;
    // Events that arrive before the snapshot, oldest first.
    const buffered: WorldEvent[] = [];
    const fail = () => {
      if (lost || this.stopped) return;
      lost = true;
      this.disconnect?.();
      this.disconnect = null;
      this.lose();
    };

    this.disconnect = this.api.connectEvents({
      onOpen: () => {
        this.api.getSnapshot().then((snapshot) => {
          if (lost || this.stopped) return;
          this.store.applySnapshot(snapshot);
          // Keep only buffered events the snapshot does not already include.
          for (const e of buffered) {
            if (e.timestamp > snapshot.generatedAt) this.store.applyEvent(e);
          }
          buffered.length = 0;
          synced = true;
          this.stopPolling();
          this.attempt = 0;
          this.everConnected = true;
          this.store.setConnection('connected', 'server');
        }, fail);
      },
      onEvent: (event) => {
        if (synced) this.store.applyEvent(event);
        else buffered.push(event);
      },
      onClose: fail,
    });
  }

  private lose(): void {
    if (!this.everConnected && this.options.onInitialFailure) {
      this.options.onInitialFailure();
      return;
    }
    this.store.setConnection('reconnecting');
    this.startPolling();
    this.timer = setTimeout(() => this.open(), backoffDelay(this.attempt++));
  }

  /** Safari behind Basic auth may never open the socket, and phones sleep: poll meanwhile. */
  private startPolling(): void {
    if (this.poller !== null) return;
    this.poller = setInterval(() => {
      this.api.getSnapshot().then(
        (snapshot) => {
          if (this.poller !== null && !this.stopped) this.store.applySnapshot(snapshot);
        },
        () => {},
      );
    }, POLL_MS);
  }

  private stopPolling(): void {
    if (this.poller !== null) clearInterval(this.poller);
    this.poller = null;
  }
}
