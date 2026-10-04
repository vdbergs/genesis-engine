/**
 * Graceful shutdown: on SIGINT/SIGTERM, await stop() and then exit.
 *
 * The signal source and exit function are injectable so tests can fire a
 * signal without touching the real process.
 */

export interface SignalSource {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
}

export const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];

/**
 * Register shutdown handlers. Returns a promise that settles once a signal
 * has been handled (stop() awaited and exit() called).
 */
export function installShutdownHandlers(
  stop: () => Promise<void>,
  source: SignalSource = process,
  exit: (code: number) => void = (code) => process.exit(code),
  log: (message: string) => void = (message) => console.log(message),
): Promise<void> {
  return new Promise((resolve) => {
    let handled = false;
    for (const sig of SHUTDOWN_SIGNALS) {
      source.once(sig, () => {
        if (handled) return;
        handled = true;
        log(`\nReceived ${sig}, shutting down...`);
        stop()
          .then(
            () => exit(0),
            (error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              process.stderr.write(`shutdown error: ${detail}\n`);
              exit(1);
            },
          )
          .finally(resolve);
      });
    }
  });
}
