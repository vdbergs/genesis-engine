#!/usr/bin/env node

/**
 * Smoke test for the Claude Agent SDK adapters via the Headroom proxy.
 *
 * Opt-in manual test (not part of `npm test`). Needs a live Headroom proxy at
 * http://127.0.0.1:8787 and a Claude Code login (no ANTHROPIC_API_KEY is
 * needed or used). Runs two things on Haiku:
 *   1. one tiny single-shot prompt (no tools), and
 *   2. one tiny worker task in a temp git repo, with cwd = that repo.
 *
 * Usage:
 *   npm run build && npm run smoke:claude
 *
 * Exit codes:
 *   0 = both steps passed
 *   1 = a step failed (proxy down, not logged in, SDK error, tests failing)
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClaudeAgentProvider } from '../dist/providers/claude-agent.js';
import { runAgentWorker } from '../dist/roles/agentWorker.js';

const PROXY_URL = 'http://127.0.0.1:8787';
const SINGLE_SHOT_TIMEOUT_MS = 60_000;
const WORKER_TIMEOUT_MS = 180_000;

const config = {
  models: { haiku: { id: 'claude-haiku-4-5-20251001' } },
  proxyUrl: PROXY_URL,
  auth: 'subscription',
};

async function singleShot() {
  console.log('1. Single-shot prompt (no tools)');
  const provider = createClaudeAgentProvider(config);
  const response = await provider.complete({
    model: 'haiku',
    prompt: 'Reply with just "ok".',
    signal: AbortSignal.timeout(SINGLE_SHOT_TIMEOUT_MS),
  });
  console.log(`   text: ${response.text.slice(0, 50)}`);
  console.log(`   tokens: ${response.usage.input} in, ${response.usage.output} out`);
  if (response.text.trim() === '') {
    throw new Error('empty response');
  }
}

async function workerTask() {
  console.log('2. Worker task in a temp repo (cwd = worktree)');
  const repo = mkdtempSync(path.join(tmpdir(), 'genesis-smoke-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'smoke',
        scripts: {
          test: `node -e "if(require('fs').readFileSync('hello.txt','utf8').trim()!=='hello')process.exit(1)"`,
        },
      }),
    );
    const result = await runAgentWorker({
      issue: {
        number: 1,
        title: 'Add hello.txt',
        body: 'Create a file hello.txt in the repo root containing exactly the word hello.',
      },
      worktree: repo,
      config,
      roleConfig: { model: 'haiku' },
      turnLimit: 10,
      toolsConfig: { command_timeout_ms: 30_000, allowed_commands: ['test'], max_output_bytes: 100_000 },
      stop: AbortSignal.timeout(WORKER_TIMEOUT_MS),
    });
    console.log(`   outcome: ${result.outcome} after ${result.turns} turns`);
    console.log(`   tokens: ${result.usage.input} in, ${result.usage.output} out`);
    if (result.outcome !== 'done') {
      throw new Error(`worker ended ${result.outcome}${result.errorCode ? ` (${result.errorCode})` : ''}`);
    }
    const written = readFileSync(path.join(repo, 'hello.txt'), 'utf8').trim();
    if (written !== 'hello') {
      throw new Error(`hello.txt contains "${written}"`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

async function main() {
  console.log(`\nSmoke test: Claude Agent SDK via Headroom (${PROXY_URL}), Claude Code login\n`);
  try {
    await singleShot();
    await workerTask();
    console.log('\n✓ Smoke test passed\n');
    process.exit(0);
  } catch (error) {
    console.error(`\n✗ Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

main();
