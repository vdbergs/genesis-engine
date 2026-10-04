/**
 * Factory state: persistent open/closed tracking per factory.
 *
 * Each factory (one repository) can be opened or closed. A closed factory takes no new issues
 * until reopened, regardless of usage. State persists across restarts.
 */

/**
 * Interface for requesting graceful stops when a factory is closed.
 * Injected into the FactoryStore; the real implementation comes from #26.
 */
export interface GracefulStopper {
  /**
   * Request a graceful stop for a factory.
   * Sessions finish their current turn, commit, write a handoff note, then stop.
   * @param factoryId Repository ID of the factory to stop.
   * @param reason Why the factory is stopping (e.g., 'manual-close', 'usage-limit').
   */
  requestStop(factoryId: string, reason: string): Promise<void>;
}

/**
 * State of a single factory: open or closed, with who/when/why if closed.
 */
export interface FactoryStateRecord {
  /** Repository ID of the factory. */
  id: string;
  /** Whether this factory accepts new issues. */
  isOpen: boolean;
  /** Who closed the factory (e.g., email, username). Only set if closed. */
  closedBy?: string;
  /** When the factory was closed (epoch ms). Only set if closed. */
  closedAtMs?: number;
  /** Why the factory was closed (e.g., 'manual-close', 'usage-limit'). Only set if closed. */
  reason?: string;
}

/**
 * Serialized state of all known factories, persisted to a JSON file.
 */
export interface FactoryStoreState {
  /** Map of factory ID to its state record. */
  factories: Record<string, FactoryStateRecord>;
}
