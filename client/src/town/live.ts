import type { WorldEvent } from '@world/types';
import type { WorldApi } from '../data/api';
import type { BoardApi } from '../data/board-api';
import { backoffDelay } from '../data/connection';
import { boardToCommands, eventToCommands, type SceneCommand } from './commands';

export interface LiveTownDeps {
  api: Pick<WorldApi, 'connectEvents'>;
  board: Pick<BoardApi, 'board'>;
  /** Receives every scene command, in order. */
  emit: (commands: SceneCommand[]) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/**
 * Drives the town from the live event stream. On each (re)connect the board is loaded and its
 * tickets placed first, then events flow through the same mapper replay uses. A lost stream
 * raises `disconnected` and retries with backoff; the flag clears once the board is applied.
 * It opens its own socket to /api/events: the data layer's Connection feeds the store, this one
 * feeds scene commands, so nothing is applied twice.
 */
export class LiveTownSubscriber {
  readonly kind = 'live' as const;
  private disconnectedFlag = false;
  private attempt = 0;
  private stopped = true;
  private timer: unknown = null;
  private close: (() => void) | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly deps: LiveTownDeps) {}

  get disconnected(): boolean {
    return this.disconnectedFlag;
  }

  /** Calls `listener` when the disconnected flag changes; returns an unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) (this.deps.clearTimeout ?? clearTimeout)(this.timer as never);
    this.timer = null;
    this.close?.();
    this.close = null;
  }

  private setDisconnected(value: boolean): void {
    if (this.disconnectedFlag === value) return;
    this.disconnectedFlag = value;
    this.listeners.forEach((l) => l());
  }

  private open(): void {
    this.timer = null;
    let synced = false;
    let lost = false;
    // Events that arrive before the board is loaded, oldest first.
    const buffered: WorldEvent[] = [];
    const fail = (): void => {
      if (lost || this.stopped) return;
      lost = true;
      this.close?.();
      this.close = null;
      this.setDisconnected(true);
      this.timer = (this.deps.setTimeout ?? setTimeout)(() => this.open(), backoffDelay(this.attempt++));
    };
    this.close = this.deps.api.connectEvents({
      onOpen: () => {
        this.deps.board.board().then((board) => {
          if (lost || this.stopped) return;
          this.deps.emit(boardToCommands(board));
          for (const e of buffered) this.deps.emit(eventToCommands(e));
          buffered.length = 0;
          synced = true;
          this.attempt = 0;
          this.setDisconnected(false);
        }, fail);
      },
      onEvent: (event) => {
        if (synced) this.deps.emit(eventToCommands(event));
        else buffered.push(event);
      },
      onClose: fail,
    });
  }
}
