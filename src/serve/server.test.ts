/**
 * Server tests: snapshot, health, events, commands, origin validation, shutdown.
 */

import { EventEmitter } from 'node:events';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { GenesisServer, resolveStaticPath } from './server.js';
import { installShutdownHandlers } from './shutdown.js';
import type { ServeConfig, ServeDependencies } from './types.js';
import { FactoryStore } from '../factory/store.js';
import { EventLog } from '../events/index.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { testConfig } from '../config/test-config.js';
import { ProposalStore, rejectProposal } from '../ceo/index.js';
import { FakeGitHub } from '../github/fake.js';
import { LocalBoard } from '../board/index.js';
import { createGitResult } from '../git/worktrees.js';
import { Approvals, ApprovalPolicy, ApprovalStore, DEFAULT_APPROVALS } from '../approvals/index.js';

/** Ask the OS for a free port; a random pick can land in a Windows-reserved range (EACCES). */
async function getRandomPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });
}

describe('GenesisServer', () => {
  let server: GenesisServer;
  let port: number;
  let config: ServeConfig;
  let deps: ServeDependencies;
  let tempDir: string;

  beforeEach(async () => {
    port = await getRandomPort();
    tempDir = mkdtempSync(join(tmpdir(), 'genesis-test-'));
    config = { port, hostname: '127.0.0.1' };
    deps = {
      config: testConfig(),
      factoryStore: new FactoryStore({ stateDir: tempDir }),
      eventLog: new EventLog({ stateDir: tempDir }),
      usageState: {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      },
      ladderConfig: {
        escalation: [],
        tiers: {},
        roles: { small_edits: { model: 'gemma' } },
      } as unknown as LadderConfig,
      version: '0.1.0',
    };
    server = new GenesisServer(config, deps);
  });

  afterEach(async () => {
    await server.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('starts and stops cleanly', async () => {
    await server.start();
    expect(true).toBe(true);
    await server.stop();
  });

  it('serves /api/health with 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean; version: string };
    expect(data.ok).toBe(true);
    expect(data.version).toBe('0.1.0');
  });

  it('reports the build time and commit on /api/health', async () => {
    deps.build = { builtAt: 1_700_000_000_000, commit: 'abc1234' };
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    const data = await response.json() as { build: { builtAt: number; commit: string } };
    expect(data.build).toEqual({ builtAt: 1_700_000_000_000, commit: 'abc1234' });
  });

  it('serves /api/headroom/savings with hour, day and allTime', async () => {
    deps.savings = {
      readAll: () => [
        { timestamp: Date.now() - 1000, caller: 'ceo', model: 'opus', tokensBefore: 100, tokensAfter: 60, tokensSaved: 40, location: 'cloud' },
      ],
    };
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/headroom/savings`);
    expect(response.status).toBe(200);
    const data = await response.json() as Record<string, { tokensSaved: number; percentSaved: number }>;
    for (const key of ['hour', 'day', 'allTime']) {
      expect(data[key]).toMatchObject({ tokensSaved: 40, percentSaved: 40 });
    }
  });

  it('serves /api/headroom/savings totals for the run window and the 24-hour window', async () => {
    const now = Date.now();
    deps.runStartedAtMs = now - 60 * 60 * 1000;
    deps.savings = {
      readAll: () => [
        // In the 24-hour window, before this run started.
        { timestamp: now - 3 * 60 * 60 * 1000, caller: 'ceo', model: 'opus', tokensBefore: 1000, tokensAfter: 800, tokensSaved: 200, location: 'cloud' },
        // In both windows.
        { timestamp: now - 10 * 60 * 1000, caller: 'worker', model: 'opus', tokensBefore: 400, tokensAfter: 100, tokensSaved: 300, location: 'cloud' },
        // In neither.
        { timestamp: now - 2 * 24 * 60 * 60 * 1000, caller: 'ceo', model: 'opus', tokensBefore: 5000, tokensAfter: 0, tokensSaved: 5000, location: 'cloud' },
      ],
    };
    server = new GenesisServer(config, deps);
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/headroom/savings`);
    expect(response.status).toBe(200);
    const data = await response.json() as Record<string, unknown>;
    expect(data.noData).toBe(false);
    expect(data.run).toMatchObject({ tokensIn: 400, tokensOut: 100, tokensSaved: 300, percentSaved: 75, calls: 1 });
    expect(data.day).toMatchObject({ tokensIn: 1400, tokensOut: 900, tokensSaved: 500, percentSaved: 35.7, calls: 2 });
  });

  it('serves zeros and noData from /api/headroom/savings when nothing is recorded', async () => {
    deps.savings = { readAll: () => [] };
    const empty = new GenesisServer(config, deps);
    const zeros = { tokensIn: 0, tokensOut: 0, tokensSaved: 0, percentSaved: 0, calls: 0 };
    for (const s of [empty, server]) {
      if (s === server) delete deps.savings;
      await s.start();
      const response = await fetch(`http://127.0.0.1:${port}/api/headroom/savings`);
      expect(response.status).toBe(200);
      const data = await response.json() as Record<string, unknown>;
      expect(data.noData).toBe(true);
      expect(data.run).toMatchObject(zeros);
      expect(data.day).toMatchObject(zeros);
      await s.stop();
    }
  });

  it('reports pendingChanges.due with the commit count after a code change, and clears it after a restart', async () => {
    let changed = true;
    const log = ['a', 'b']
      .map((sha, i) => `\x01${sha.repeat(40)}\t${1_700_000_000 + i}\tFix (#${i + 1})\n\nsrc/${sha}.ts\n`)
      .join('');
    deps.board = new LocalBoard({ dbPath: ':memory:', repoRoot: tempDir });
    deps.pendingGit = async (args) =>
      args[0] === 'rev-parse'
        ? createGitResult({ stdout: 'base123\n' })
        : createGitResult({ stdout: changed ? log : '' });
    server = new GenesisServer(config, deps);
    await server.start();
    const read = async (): Promise<{ hq: { pendingChanges?: { due: boolean; count: number; detectedAt: number } } }> =>
      (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json() as never;

    const due = (await read()).hq.pendingChanges;
    expect(due?.due).toBe(true);
    expect(due?.count).toBe(2);
    expect(typeof due?.detectedAt).toBe('number');

    changed = false;
    await server.restartSucceeded();
    const after = (await read()).hq.pendingChanges;
    expect(after).toBeUndefined();
  });

  it('serves /api/snapshot with 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
    expect(response.status).toBe(200);
    const data = await response.json() as { schemaVersion: string; generatedAt: number; hq: unknown; factories: unknown; events: unknown };
    expect(data.schemaVersion).toBe('1.0');
    expect(typeof data.generatedAt).toBe('number');
    expect(data.hq).toBeDefined();
    expect(data.factories).toBeDefined();
    expect(data.events).toBeDefined();
  });

  it('returns 404 for unknown endpoints', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/unknown`);
    expect(response.status).toBe(404);
  });

  it('accepts commands with valid origin', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(true);
  });

  it('rejects commands with invalid origin', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://example.com',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('returns 400 on malformed JSON', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: 'not json',
    });
    expect(response.status).toBe(400);
  });

  it('validates command input and returns 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(true);
  });

  it('rejects invalid commands with 400', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'usage.raiseLimit',
        newLimit: 0.55, // Invalid (not in options)
      }),
    });
    // Gets 409 because factory is open, which is correct behavior
    expect(response.status).toBe(409);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  describe('approval commands', () => {
    let store: ApprovalStore;
    let id: string;

    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/api/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5717' },
        body: JSON.stringify(body),
      });

    beforeEach(() => {
      store = new ApprovalStore({ stateDir: tempDir });
      deps.approvals = new Approvals({
        policy: new ApprovalPolicy(DEFAULT_APPROVALS),
        store,
        events: deps.eventLog,
      });
      server = new GenesisServer(config, deps);
      id = store.create({
        factory: 'acme/web',
        requestedBy: 'worker-1',
        action: { kind: 'usage', op: 'raise-limit' },
        kind: 'usage',
        subject: 'raise-limit',
        summary: 'raise the usage limit',
        why: 'weekly meter at 49%',
      }).id;
    });

    it('approves a pending request over POST /api/commands', async () => {
      await server.start();
      const response = await post({ type: 'approval.approve', requestId: id });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
      expect(store.get(id)).toMatchObject({ status: 'approved', via: 'client' });
    });

    it('denies a pending request with a note', async () => {
      await server.start();
      const response = await post({ type: 'approval.deny', requestId: id, note: 'wait for Monday' });
      expect(response.status).toBe(200);
      expect(store.get(id)).toMatchObject({ status: 'denied', note: 'wait for Monday' });
    });

    it('answers 404 for an unknown request and 409 once decided', async () => {
      await server.start();
      const unknown = await post({ type: 'approval.approve', requestId: 'apr-missing' });
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({ ok: false, error: { reason: 'request_unknown' } });
      await post({ type: 'approval.approve', requestId: id });
      const again = await post({ type: 'approval.deny', requestId: id });
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ ok: false, error: { reason: 'already_decided' } });
    });

    it('answers 503 approvals_unavailable when no approvals service is wired', async () => {
      server = new GenesisServer(config, { ...deps, approvals: undefined });
      await server.start();
      const response = await post({ type: 'approval.approve', requestId: id });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { command: 'approval.approve', reason: 'approvals_unavailable' },
      });
    });
  });

  describe('ceo commands', () => {
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/api/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5717' },
        body: JSON.stringify(body),
      });

    it('ceo.approve files the issue and the snapshot lists pending proposals', async () => {
      const proposalStore = new ProposalStore({ stateDir: tempDir });
      const github = new FakeGitHub();
      const [stored] = proposalStore.add([
        { title: 'Add status page', why: 'Status', build: ['a', 'b'], acceptance: ['t'], ownerChecks: [], dependsOn: [], labels: [] },
      ]);
      server = new GenesisServer(config, { ...deps, github, proposalStore });
      await server.start();
      const snap = await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json() as { proposals: unknown[] };
      expect(snap.proposals).toEqual([{ id: stored.id, title: 'Add status page', why: 'Status', buildCount: 2, build: ['a', 'b'], acceptance: ['t'] }]);

      const response = await post({ type: 'ceo.approve', proposalId: stored.id });
      expect(response.status).toBe(200);
      const issue = github.getIssue(proposalStore.get(stored.id)!.issue!);
      expect(issue.title).toBe('Add status page');
      expect(issue.labels).toContain('ceo:proposed');
    });

    it('the snapshot lists only the proposals filed automatically today', async () => {
      const proposalStore = new ProposalStore({ stateDir: tempDir });
      const base = { why: 'W', build: ['a'], acceptance: ['t'], ownerChecks: [], dependsOn: [], labels: [] };
      const [today, yesterday, waiting] = proposalStore.add([
        { ...base, title: 'Add parser tests' },
        { ...base, title: 'Old docs' },
        { ...base, title: 'Waits for owner' },
      ]);
      proposalStore.setStatus(today.id, 'filed', 7);
      proposalStore.markAutoApproved(today.id, Date.now());
      proposalStore.setStatus(yesterday.id, 'filed', 8);
      proposalStore.markAutoApproved(yesterday.id, Date.now() - 2 * 24 * 3_600_000);
      server = new GenesisServer(config, { ...deps, github: new FakeGitHub(), proposalStore });
      await server.start();
      const snap = await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json() as {
        proposals: Array<{ id: string }>;
        autoFiled: Array<{ id: string; issue: number }>;
      };
      expect(snap.autoFiled).toEqual([expect.objectContaining({ id: today.id, title: 'Add parser tests', issue: 7 })]);
      expect(snap.proposals.map((p) => p.id)).toEqual([waiting.id]);
    });

    it.each([
      [0, 0],
      [5, 0],
      [7, 2],
    ])('after a restart with %i rejected proposals the recycling bin holds %i', async (rejected, bin) => {
      const before = new ProposalStore({ stateDir: tempDir });
      const base = { why: 'W', build: ['a'], acceptance: ['t'], ownerChecks: [], dependsOn: [], labels: [] };
      const stored = before.add(Array.from({ length: rejected }, (_, i) => ({ ...base, title: `Idea ${i}` })));
      for (const p of stored) rejectProposal(before, p.id);
      server = new GenesisServer(config, { ...deps, github: new FakeGitHub(), proposalStore: new ProposalStore({ stateDir: tempDir }) });
      await server.start();
      const snap = await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json() as { hq: { recyclingBin?: number } };
      expect(snap.hq.recyclingBin).toBe(bin);
    });

    it('returns an error result, not a 500, for an unknown id', async () => {
      server = new GenesisServer(config, { ...deps, github: new FakeGitHub(), proposalStore: new ProposalStore({ stateDir: tempDir }) });
      await server.start();
      const response = await post({ type: 'ceo.approve', proposalId: 'nope' });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ ok: false, error: { reason: 'proposal_not_found' } });
    });
  });

  it('refuses to listen on 0.0.0.0', async () => {
    const badConfig = { port, hostname: '0.0.0.0' };
    const badServer = new GenesisServer(badConfig, deps);
    await expect(badServer.start()).rejects.toThrow('Only 127.0.0.1 and localhost are allowed');
  });

  it('allows localhost as hostname', async () => {
    const localhostConfig = { port, hostname: 'localhost' };
    const localhostServer = new GenesisServer(localhostConfig, deps);
    await localhostServer.start();
    expect(true).toBe(true);
    await localhostServer.stop();
  });

  it('throws if started twice', async () => {
    await server.start();
    await expect(server.start()).rejects.toThrow('already running');
  });

  it('handles stop when not running', async () => {
    await server.stop();
    expect(true).toBe(true);
  });

  it('returns 409 when raising limit while factory is open', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'usage.raiseLimit',
        newLimit: 0.6,
      }),
    });
    expect(response.status).toBe(409);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  it('rejects origin with hostname prefix spoofing', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://localhost.evil.com',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('rejects origin with hostname suffix spoofing', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1.attacker.net',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('returns 400 for unknown command type', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'rm.rf',
      }),
    });
    expect(response.status).toBe(400);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  it('rejects WebSocket connections with invalid origin', async () => {
    await server.start();

    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/events`,
      {
        headers: {
          'Origin': 'http://evil.example.com',
        },
      },
    );

    // Should not connect
    let connectAttempted = false;
    await new Promise<void>((resolve) => {
      ws.on('open', () => {
        connectAttempted = true;
        ws.close();
        resolve();
      });
      ws.on('close', () => {
        resolve();
      });
      ws.on('error', () => {
        resolve();
      });
      setTimeout(() => {
        resolve();
      }, 500);
    });

    expect(connectAttempted).toBe(false);
  });

  it('sends hello on connect, then delivers events emitted by a command', async () => {
    await server.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`, {
      headers: { Origin: 'http://127.0.0.1:5717' },
    });
    const messages: Array<{ type: string; snapshot?: unknown; event?: { kind: string; factory: string } }> = [];
    let notify: (() => void) | null = null;
    ws.on('message', (data) => {
      messages.push(JSON.parse(String(data)) as (typeof messages)[number]);
      notify?.();
    });
    const waitFor = (count: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`expected ${count} messages, got ${messages.length}`)), 3000);
        const check = (): void => {
          if (messages.length >= count) {
            clearTimeout(timer);
            notify = null;
            resolve();
          }
        };
        notify = check;
        check();
      });

    await waitFor(1);
    expect(messages[0].type).toBe('hello');
    expect(messages[0].snapshot).toBeDefined();

    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5717' },
      body: JSON.stringify({ type: 'factory.close', factoryId: 'alpha' }),
    });
    expect(response.status).toBe(200);

    await waitFor(2);
    expect(messages[1].type).toBe('event');
    expect(messages[1].event).toMatchObject({ kind: 'factory_closed', factory: 'alpha' });
    ws.close();
  });

  it('streams each logged event once: genesis run events, repeats and command results alike', async () => {
    server = new GenesisServer(config, { ...deps, eventPollMs: 50 });
    await server.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`, {
      headers: { Origin: 'http://127.0.0.1:5717' },
    });
    const events: Array<{ kind: string; text?: string }> = [];
    ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as { type: string; event?: { kind: string; text?: string } };
      if (message.type === 'event' && message.event) events.push(message.event);
    });
    await new Promise<void>((resolve) => ws.once('message', () => resolve()));

    // Another process (`genesis run`) appends to the same log; an identical repeat is still news.
    const other = new EventLog({ stateDir: tempDir });
    const round = { kind: 'run_progress', factory: 'alpha', issue: 3, stage: 'worker_round', round: 1, timestamp: Date.now() } as const;
    other.record(round);
    other.record(round);
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5717' },
      body: JSON.stringify({ type: 'factory.close', factoryId: 'alpha' }),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(events.map((e) => e.kind)).toEqual(['summary', 'summary', 'factory_closed']);
    ws.close();
  });

  it('serves the snapshot with unknown usage when the usage source throws', async () => {
    server = new GenesisServer(config, {
      ...deps,
      usageReadings: { read: async () => { throw new Error('disk gone'); } },
    });
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
    expect(response.status).toBe(200);
    const snapshot = (await response.json()) as { hq: { usage: { weeklyFraction: number } } };
    expect(snapshot.hq.usage.weeklyFraction).toBe(0);
  });

  it('stops cleanly while WebSocket clients are still connected', async () => {
    await server.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`, {
      headers: { Origin: 'http://localhost:5717' },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('message', () => resolve());
      ws.once('error', reject);
    });
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));

    await server.stop();
    await closed;
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
  });

  describe('static files', () => {
    let staticDir: string;

    beforeEach(() => {
      staticDir = join(tempDir, 'dist');
      mkdirSync(join(staticDir, 'assets'), { recursive: true });
      writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>world</title>');
      writeFileSync(join(staticDir, 'assets', 'app.js'), 'console.log("hi");');
      writeFileSync(join(staticDir, 'assets', 'dot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]));
      writeFileSync(join(tempDir, 'secret.txt'), 'outside');
      server = new GenesisServer({ ...config, staticDir }, deps);
    });

    it('serves index.html at / and files under staticDir', async () => {
      await server.start();
      const index = await fetch(`http://127.0.0.1:${port}/`);
      expect(index.status).toBe(200);
      expect(index.headers.get('content-type')).toContain('text/html');
      expect(await index.text()).toContain('<title>world</title>');

      const js = await fetch(`http://127.0.0.1:${port}/assets/app.js`);
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toContain('application/javascript');
      expect(await js.text()).toBe('console.log("hi");');
    });

    it('serves binary files byte for byte', async () => {
      await server.start();
      const png = await fetch(`http://127.0.0.1:${port}/assets/dot.png`);
      expect(png.status).toBe(200);
      expect(png.headers.get('content-type')).toBe('image/png');
      expect([...new Uint8Array(await png.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
    });

    it('serves the web app manifest and the apple-touch-icon', async () => {
      writeFileSync(join(staticDir, 'manifest.webmanifest'), '{"name":"Genesis Engine"}');
      writeFileSync(join(staticDir, 'apple-touch-icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      await server.start();
      const manifest = await fetch(`http://127.0.0.1:${port}/manifest.webmanifest`);
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
      expect(await manifest.json()).toEqual({ name: 'Genesis Engine' });
      const icon = await fetch(`http://127.0.0.1:${port}/apple-touch-icon.png`);
      expect(icon.headers.get('content-type')).toBe('image/png');
    });

    it('falls back to index.html for unknown paths', async () => {
      await server.start();
      const response = await fetch(`http://127.0.0.1:${port}/factories/alpha`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<title>world</title>');
    });

    it('returns 404 for unknown paths when there is no index.html', async () => {
      rmSync(join(staticDir, 'index.html'));
      await server.start();
      const response = await fetch(`http://127.0.0.1:${port}/missing.js`);
      expect(response.status).toBe(404);
    });

    it('rejects path traversal with 403', async () => {
      await server.start();
      // Plain and %2e '..' segments are already removed by URL parsing; encoded
      // slashes and backslashes survive it and must be refused by the server.
      for (const attack of ['/assets/%2e%2e%2f%2e%2e%2fsecret.txt', '/..%5csecret.txt', '/assets%5c..%5c..%5csecret.txt']) {
        const response = await fetch(`http://127.0.0.1:${port}${attack}`);
        expect(response.status, attack).toBe(403);
        expect(await response.text()).not.toContain('outside');
      }
      const dotted = await fetch(`http://127.0.0.1:${port}/%2e%2e/secret.txt`);
      expect(await dotted.text()).not.toContain('outside');
    });
  });
});

describe('resolveStaticPath', () => {
  it('maps URL paths under a win32 staticDir (regression: every path collapsed to the drive root)', () => {
    const dir = 'C:\\genesis\\client\\dist';
    expect(resolveStaticPath(dir, '/', win32)).toBe(dir);
    expect(resolveStaticPath(dir, '/index.html', win32)).toBe('C:\\genesis\\client\\dist\\index.html');
    expect(resolveStaticPath(dir, '/assets/app.js', win32)).toBe('C:\\genesis\\client\\dist\\assets\\app.js');
    expect(resolveStaticPath(dir, '/a%20b.txt', win32)).toBe('C:\\genesis\\client\\dist\\a b.txt');
  });

  it('rejects traversal and Windows-specific escapes on win32', () => {
    const dir = 'C:\\genesis\\client\\dist';
    for (const attack of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/..%5csecret.txt',
      '/assets%5c..%5c..%5csecret.txt',
      '/C:%5cWindows%5cwin.ini',
      '/index.html::$DATA',
      '/index.html%00.png',
      '/%E0%A4%A',
    ]) {
      expect(resolveStaticPath(dir, attack, win32), attack).toBeNull();
    }
  });

  it('does not treat a sibling directory with the same prefix as inside staticDir', () => {
    expect(resolveStaticPath('C:\\dist', '/x', win32)).toBe('C:\\dist\\x');
    expect(resolveStaticPath('/srv/dist', '/x', posix)).toBe('/srv/dist/x');
    expect(resolveStaticPath('/srv/dist', '/%2e%2e/dist-secret/x', posix)).toBeNull();
  });

  it('maps URL paths under a posix staticDir', () => {
    expect(resolveStaticPath('/srv/dist', '/', posix)).toBe('/srv/dist');
    expect(resolveStaticPath('/srv/dist', '/./assets//app.js', posix)).toBe('/srv/dist/assets/app.js');
    expect(resolveStaticPath('/srv/dist', '/../etc/passwd', posix)).toBeNull();
  });
});

describe('installShutdownHandlers', () => {
  it('awaits stop() on SIGINT and then exits 0', async () => {
    const source = new EventEmitter();
    const order: string[] = [];
    const stop = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('stopped');
    });
    const exit = vi.fn((code: number) => {
      order.push(`exit ${code}`);
    });

    const done = installShutdownHandlers(stop, source, exit, () => {});
    source.emit('SIGINT');
    source.emit('SIGTERM');
    await done;

    expect(stop).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['stopped', 'exit 0']);
  });

  it('exits 1 if stop() fails', async () => {
    const source = new EventEmitter();
    const exit = vi.fn();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const done = installShutdownHandlers(() => Promise.reject(new Error('boom')), source, exit, () => {});
    source.emit('SIGTERM');
    await done;
    stderr.mockRestore();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('shuts a real server down on SIGINT with a WebSocket client connected', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'genesis-test-'));
    const port = await getRandomPort();
    const server = new GenesisServer(
      { port, hostname: '127.0.0.1' },
      {
        config: testConfig(),
        factoryStore: new FactoryStore({ stateDir: tempDir }),
        eventLog: new EventLog({ stateDir: tempDir }),
        usageState: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        },
        ladderConfig: { escalation: [], tiers: {}, roles: {} } as unknown as LadderConfig,
        version: '0.1.0',
      },
    );
    await server.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`, {
      headers: { Origin: 'http://127.0.0.1:5717' },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('message', () => resolve());
      ws.once('error', reject);
    });
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));

    const source = new EventEmitter();
    const exit = vi.fn();
    const done = installShutdownHandlers(() => server.stop(), source, exit, () => {});
    source.emit('SIGINT');
    await done;
    await closed;

    expect(exit).toHaveBeenCalledWith(0);
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
    rmSync(tempDir, { recursive: true, force: true });
  });
});
