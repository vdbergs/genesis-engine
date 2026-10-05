export { RunLoop, FakeIssueRunner, type IssueRunner, type Outcome } from './loop.js';
export {
  acquireRunLock,
  acquireRunLockOrReport,
  installRunLock,
  RunLockHeldError,
  type RunLock,
} from './lock.js';
export type { CanStartNewIssueFn, IsClaudePausedFn, RunLoopOptions } from './loop.js';
