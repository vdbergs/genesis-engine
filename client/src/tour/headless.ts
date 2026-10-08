/**
 * Entry for `genesis town tour --headless` (run with vite-node, so the client's aliases work):
 * plays the tour on a fake clock, prints one line per mechanic, and exits non-zero unless every
 * mechanic happened, nothing errored and the tour fits in the time limit.
 */
import { headlessReport } from './tour';

const { code, lines } = headlessReport();
process.stdout.write(`${lines.join('\n')}\n`);
process.exitCode = code;
