/**
 * Session management: graceful stops, handoff notes, and context continuation.
 *
 * Public exports for session control, note persistence, and stop coordination.
 */

export type { HandoffNote } from './handoff.js';
export { formatHandoffNote, parseHandoffNote } from './handoff.js';

export type { FileSystem } from './handoff-io.js';
export {
  RealFileSystem,
  clearHandoffNote,
  getHandoffNotePath,
  readHandoffNote,
  writeHandoffNote,
} from './handoff-io.js';

export type { StopReason, StopRequest, StopControllerOptions } from './stop-controller.js';
export { StopController } from './stop-controller.js';
