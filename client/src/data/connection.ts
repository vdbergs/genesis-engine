import type { WorldEvent } from '@world/types';
import type { WorldApi } from './api';
import type { WorldStore } from './store';

export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
/** While the socket is down the snapshot is polled this often, so the view keeps moving. */
export const POLL_MS = 4000;
/**
 * While the socket is up the snapshot is still re-read this often: some changes reach the view
 * only through it (new CEO proposals, a ticket needing the owner), so without it they showed
 * only after a page refresh.
 */
export const REFRESH_MS = 5000;

/** 1 s, 2 s, 4 s ... capped at 30 s. */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_MIN_MS * 2 ** attempt, BACKOFF_MAX_MS);
}

export interface ConnectionOptions {
  /** Called instead of retrying if the very first attempt fails, e.g. to fall back to fixtures. */
  onInitialFailure?: () => void;
  /** Re-read interval while connected; defaults to {@link REFRESH_MS}, 0 turns it off. */
  refreshMs?: number;
  /** False while the page is hidden (a background tab or a sleeping phone): refreshes are skipped. */
  visible?: () => boolean;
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
  private refresher: ReturnType<typeof setInterval> | null = null;
  private refreshing = false;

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
    this.stopRefreshing();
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
          this.startRefreshing();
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
    this.stopRefreshing();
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

  /** While connected: a quiet snapshot re-read every few seconds, one at a time, skipped while hidden. */
  private startRefreshing(): void {
    const every = this.options.refreshMs ?? REFRESH_MS;
    if (this.refresher !== null || every <= 0) return;
    const visible = this.options.visible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
    this.refresher = setInterval(() => {
      if (this.refreshing || !visible()) return;
      this.refreshing = true;
      this.api.getSnapshot().then(
        (snapshot) => {
          this.refreshing = false;
          if (this.refresher !== null && !this.stopped) this.store.refreshSnapshot(snapshot);
        },
        () => {
          // A missed refresh is harmless: the next one, or the socket, catches up.
          this.refreshing = false;
        },
      );
    }, every);
  }

  private stopRefreshing(): void {
    if (this.refresher !== null) clearInterval(this.refresher);
    this.refresher = null;
    this.refreshing = false;
  }
}
