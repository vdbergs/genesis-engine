#!/usr/bin/env node

/**
 * Smoke test for Claude adapter via Headroom proxy.
 *
 * Sends a single tiny prompt through the local Headroom proxy to verify
 * the Claude adapter is working end-to-end. This is an opt-in manual test
 * (not part of `npm test`) that requires a live Headroom proxy at
 * http://127.0.0.1:8787.
 *
 * Usage:
 *   npm run smoke:claude
 *
 * Exit codes:
 *   0 = success (response received and token usage recorded)
 *   1 = error (proxy down, SDK error, or request failed)
 */

import { createClaudeProvider } from '../dist/providers/claude.js';

const PROXY_URL = 'http://127.0.0.1:8787';
const TIMEOUT_MS = 10000;

async function main() {
  console.log(`\nSmoke test: Claude adapter via Headroom proxy`);
  console.log(`Proxy URL: ${PROXY_URL}`);
  console.log(`Timeout: ${TIMEOUT_MS}ms\n`);

  const config = {
    models: {
      sonnet: { id: 'claude-sonnet-5-5' },
    },
  };

  const provider = createClaudeProvider(config, PROXY_URL);
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  try {
    const response = await provider.complete({
      model: 'sonnet',
      prompt: 'Reply with just "ok".',
      signal,
    });

    console.log(`✓ Response received`);
    console.log(`  Text: ${response.text.slice(0, 50)}${response.text.length > 50 ? '...' : ''}`);
    console.log(`  Input tokens: ${response.usage.input}`);
    console.log(`  Output tokens: ${response.usage.output}`);
    console.log(`  Stop reason: ${response.stopReason}\n`);

    process.exit(0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`✗ Error: ${message}\n`);
    process.exit(1);
  }
}

main();
