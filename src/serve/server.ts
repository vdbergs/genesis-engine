/**
 * HTTP server: snapshot, events, commands, health endpoints.
 *
 * Listens on 127.0.0.1 only, refuses 0.0.0.0. WebSocket sends hello + heartbeat.
 * Commands are validated against origin (127.0.0.1 or localhost only).
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { readFileSync, statSync } from 'node:fs';
import nodePath from 'node:path';
import { clearDrain, isDraining, requestDrain } from '../run/drain.js';
import { buildSnapshot, lineAgentId, mapEventToWorldEvent } from '../world/snapshot.js';
import { LineAssigner } from '../world/lines.js';
import type { LocalBoard } from '../board/index.js';
import { handleCommand } from '../world/commands.js';
import { buildTownLayout, parsePreviousSlots, workerSlotIds } from '../world/town-layout.js';
import type { WorldEvent, WorldCommand } from '../world/index.js';
import type { ServeConfig, ServeDependencies } from './types.js';
import {
  HOT_RELOAD_SECTIONS,
  MAX_CONFIG_BODY_BYTES,
  MAX_WEEKLY_LIMIT,
  PLAN_FIVE_HOUR_PAUSE,
  PLAN_WEEKLY_LIMIT,
  publicConfig,
  saveConfigPatch,
  type ConfigSaveRequest,
} from '../config/index.js';
import type { FactoryTier } from '../world/types.js';
import {
  addReferenceWithPR,
  MAX_IMAGE_BYTES,
  MAX_NOTE_LENGTH,
  ReferenceStore,
  REFERENCES_REPO_PATH,
} from '../references/index.js';
import { spawnGitRunner } from '../git/worktrees.js';
import { PENDING_BASELINE_FILE, PendingTracker, pendingChangeLines, pendingStatus, type PendingState } from '../pending/index.js';
import { savingsReport } from '../savings/index.js';
import { fetchHeadroomDay, withHeadroomDay, type HeadroomDay } from '../savings/headroom-day.js';
import { handleReviewRoute } from './review-endpoint.js';
import { StaffLog, type StaffView } from '../staff/index.js';
import { unknownReading, type UsageReading } from '../usage/readings.js';
import { answerChat, MAX_CHAT_MESSAGE_LENGTH, type ChatContext } from '../ceo/chat.js';
import { startOfLocalDay, type PlanContext } from '../ceo/index.js';
import { localStamp } from '../notify/formatter.js';
import { factoryHealthLines } from '../ceo/factory-stats.js';
import { GitHubNotFoundError, GitHubValidationError } from '../github/types.js';
import {
  addOwnerTicket,
  archiveView,
  boardView,
  isMoveTarget,
  MAX_TICKET_BODY_LENGTH,
  MAX_TICKET_TITLE_LENGTH,
  moveTicket,
  ticketDetail,
  ticketLine,
} from '../board/owner.js';

type PathImpl = Pick<typeof nodePath, 'resolve' | 'join' | 'sep'>;

/** The CEO chat's view of the world: the snapshot boiled down, recent events, issues, proposals. */
export function chatContext(
  snapshot: ReturnType<typeof buildSnapshot>,
  openIssueTitles: string[],
  pendingProposalTitles: string[],
  crew?: { staff: StaffView; maxParallel?: number },
): ChatContext {
  const usage = snapshot.hq.usage;
  const titles = snapshot.issueTitles ?? {};
  const issue = (n: number): string => (titles[String(n)] ? `#${n} (${titles[String(n)]})` : `#${n}`);
  const pct = (f: number): string => `${Math.round(f * 100)}%`;
  const lines = [
    `Now: ${localStamp(Date.now())}. Every time below is the owner's local time.`,
    `Usage: weekly ${pct(usage.weeklyFraction)} of a ${pct(usage.currentLimit)} limit, 5-hour window ${pct(usage.fiveHourFraction)}, alert ${usage.alertLevel}${usage.awaitingCEO ? ', paused waiting for the owner' : ''}.`,
    `Headroom proxy ${snapshot.hq.proxyHealthy ? 'healthy' : 'DOWN'}.`,
    // Who is working comes from the staff board when there is one: the town's factory shows
    // one worker figure, which made the CEO say "only one worker" while eight agents worked.
    ...(crew ? crewLines(crew.staff, crew.maxParallel, issue) : []),
    ...snapshot.factories.map((f) => {
      const agents = f.zones.flatMap((z) => z.agents);
      const parts = [
        `Factory ${f.id}: ${f.isOpen ? 'open' : 'closed'}, ${f.nameplate}`,
        ...(crew
          ? []
          : [
              ...agents
                .filter((a) => a.currentIssue !== null)
                .map((a) => `${a.role} (${a.model}) ${a.activity} on ${issue(a.currentIssue as number)}`),
              agents.some((a) => a.currentIssue !== null) ? '' : 'no issue in progress',
            ]),
        f.dockQueue.length ? `PRs waiting: ${f.dockQueue.map((p) => `#${p.number} ${p.title}`).join('; ')}` : 'no PRs waiting',
        f.needsYou?.length ? `needs you: ${f.needsYou.map(issue).join(', ')}` : '',
      ];
      return parts.filter(Boolean).join(', ') + '.';
    }),
  ];
  return {
    snapshot: lines.join('\n'),
    recentEvents: snapshot.events.slice(0, 20).map((e) => {
      const { kind, timestamp, ...rest } = e;
      const about = 'issue' in e && typeof e.issue === 'number' ? ` ${issue(e.issue)}` : '';
      return `${localStamp(timestamp)} ${kind}${about} ${JSON.stringify(rest)}`;
    }),
    openIssueTitles,
    pendingProposalTitles,
  };
}


const ROLE_WORDS: Record<string, string> = {
  planner: 'planner',
  plan_reviewer: 'plan reviewer',
  worker: 'worker',
  reviewer: 'reviewer',
  critic: 'critic',
  qa: 'QA',
  artist: 'Artist',
  auditor: 'auditor',
  performance_reviewer: 'performance reviewer',
  foreman: 'foreman',
};

/** The agents working right now, from the staff board: all of them run in parallel. */
export function crewLines(staff: StaffView, maxParallel: number | undefined, issue: (n: number) => string): string[] {
  const working = staff.working;
  const tickets = new Set(working.map((m) => m.issue));
  const head =
    `Agents at work right now: ${working.length} on ${tickets.size} ticket${tickets.size === 1 ? '' : 's'}, all in parallel` +
    (maxParallel ? ` (up to ${maxParallel} tickets at once).` : '.') +
    ' Each ticket has its own agent for its current step (planner, plan reviewer, worker, reviewer or critic); tickets do not wait for one shared worker.';
  if (working.length === 0) return [`Agents at work right now: none.`];
  return [
    head,
    ...working.map(
      (m) =>
        `- ${ROLE_WORDS[m.role] ?? m.role} (${m.model}) on ${issue(m.issue)}${m.round > 1 ? `, round ${m.round}` : ''}, since ${localStamp(m.startedAt)}`,
    ),
  ];
}

/** Today's UTC date (YYYY-MM-DD), the day `EventLog.getAll` reads. */
function todayUtc(): string {
  return new Date().toISOString().split('T')[0];
}

/**
 * Map a URL pathname onto a file under staticDir, or null if it would escape it.
 *
 * The pathname is split on '/' (URL semantics) before any OS path function sees
 * it, so Windows separators can't change its meaning. Segments that decode to
 * '..', contain a separator, a drive/stream colon or a null byte are rejected.
 * `path` is injectable so tests can exercise win32 behaviour on POSIX CI.
 */
export function resolveStaticPath(
  staticDir: string,
  pathname: string,
  path: PathImpl = nodePath,
): string | null {
  const segments: string[] = [];
  for (const raw of pathname.split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === '' || segment === '.') continue;
    if (segment === '..' || /[\\/:\0]/.test(segment)) return null;
    segments.push(segment);
  }

  const baseDir = path.resolve(staticDir);
  const resolved = path.join(baseDir, ...segments);
  if (resolved !== baseDir && !resolved.startsWith(baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

/** Server implementation. */
export class GenesisServer {
  private server: ReturnType<typeof createServer> | null = null;
  private wss: WebSocketServer | null = null;
  private listeners: Set<WebSocket> = new Set();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private tailInterval: NodeJS.Timeout | null = null;
  /** How many of the day's logged events have been streamed, and which UTC day that count is for. */
  /** Which line each running ticket holds, kept across snapshots. */
  private readonly lines = new LineAssigner();
  private tailSeen = 0;
  private tailDay = '';
  private isRunning = false;
  /** Start of the savings report's run window. */
  private readonly runStartedAtMs: number;
  /** The staff board's log on the board database, opened on first use. */
  private staffLog: StaffLog | undefined;
  /** Changes on main since this build started; needs the local board for ticket labels. */
  private pending: PendingTracker | undefined;
  private pendingState: PendingState = { changes: [], oldestAt: null };

  constructor(
    private serveConfig: ServeConfig,
    private deps: ServeDependencies,
  ) {
    this.runStartedAtMs = deps.runStartedAtMs ?? Date.now();
  }

  /** The restart script reported a successful start: the running build is now main, nothing is due. */
  async restartSucceeded(): Promise<void> {
    await this.pending?.markRestarted();
    this.pendingState = { changes: [], oldestAt: null };
  }

  /** Start the server. */
  async start(): Promise<void> {
    if (this.isRunning) {
      throw new Error('Server is already running');
    }

    // Validate hostname
    const hostname = this.serveConfig.hostname || '127.0.0.1';
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
      throw new Error(`Invalid hostname: ${hostname}. Only 127.0.0.1 and localhost are allowed.`);
    }

    const localBoard = this.deps.board;
    if (localBoard) {
      this.pending = new PendingTracker({
        repoRoot: this.deps.references?.repoRoot ?? process.cwd(),
        labelsOf: (ticket) => localBoard.get(ticket)?.labels ?? [],
        minIntervalMs: 5000,
        ...(this.deps.stateDir ? { baselinePath: nodePath.join(this.deps.stateDir, PENDING_BASELINE_FILE) } : {}),
        ...(this.deps.pendingGit ? { git: this.deps.pendingGit } : {}),
      });
      // A restart starts a new process, so a server coming up is the restart script's
      // successful start: the baseline taken here is what clears the sign.
      await this.pending.start();
    }

    this.server = createServer((req, res) => this.handleRequest(req, res));
    this.wss = new WebSocketServer({ noServer: true });

    // Handle WebSocket upgrade
    this.server.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/api/events') {
        // Validate origin on WebSocket upgrade
        const origin = req.headers.origin;
        if (!this.isAllowedOrigin(origin)) {
          socket.destroy();
          return;
        }
        this.wss!.handleUpgrade(req, socket, head, (ws) => {
          this.handleWebSocket(ws);
        });
      } else {
        socket.destroy();
      }
    });

    return new Promise((resolve, reject) => {
      this.server!.listen(this.serveConfig.port, hostname, () => {
        this.isRunning = true;
        console.log(`Server listening on ${hostname}:${this.serveConfig.port}`);
        this.startHeartbeat();
        this.startEventTail();
        resolve();
      });
      this.server!.once('error', reject);
    });
  }

  /** Stop the server. */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    if (this.tailInterval) {
      clearInterval(this.tailInterval);
      this.tailInterval = null;
    }

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    // Close all WebSocket connections
    for (const ws of this.listeners) {
      ws.terminate();
    }
    this.listeners.clear();

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }

    return new Promise((resolve, reject) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close((err) => {
        this.server = null;
        this.isRunning = false;
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  /** Handle HTTP requests. */
  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/snapshot') {
        const snapshot = await this.currentSnapshot();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(snapshot));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/town-layout') {
        // One factory block per worker slot on the snapshot's roster; `?slots=n` swaps in
        // slot-1..slot-n for tests and tooling. `?prev={"id":slot}` carries a client's sticky slots so
        // the layout matches a town that has grown or shrunk (bad entries are dropped).
        const query = new URL(req.url || '/', 'http://localhost').searchParams;
        const slots = Number(query.get('slots'));
        const ids = Number.isInteger(slots) && slots > 0
          ? Array.from({ length: Math.min(slots, 64) }, (_, i) => `slot-${i + 1}`)
          : workerSlotIds((await this.currentSnapshot()).factories);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(buildTownLayout(ids, parsePreviousSlots(query.get('prev'), ids))));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: this.deps.version, build: this.deps.build }));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/headroom/savings') {
        const report = savingsReport(this.deps.savings?.readAll() ?? [], Date.now(), this.runStartedAtMs);
        // Today's totals come from Headroom itself: the per-call ledger cannot measure Claude
        // calls (the Agent SDK hides Headroom's response headers), so it reads 0.
        const today = await this.headroomDay();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(today ? withHeadroomDay(report, today) : report));
        return;
      }

      if (pathname === '/api/drain' && ['POST', 'OPTIONS'].includes(req.method ?? '')) {
        await this.handleDrain(req, res);
        return;
      }

      if (pathname === '/api/config' && ['GET', 'PUT', 'OPTIONS'].includes(req.method ?? '')) {
        await this.handleConfig(req, res);
        return;
      }

      if (pathname === '/api/references' || pathname.startsWith('/api/references/')) {
        await this.handleReferences(req, res, pathname);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/commands') {
        await this.handleCommand(req, res);
        return;
      }

      if (pathname === '/api/board' || pathname.startsWith('/api/board/')) {
        await this.handleBoard(req, res, pathname);
        return;
      }

      if (pathname === '/api/reviews' || pathname.startsWith('/api/reviews/')) {
        await this.handleReviews(req, res, pathname, new URL(req.url || '/', 'http://localhost'));
        return;
      }

      if (pathname === '/api/staff' || pathname.startsWith('/api/staff/')) {
        this.handleStaff(req, res, pathname);
        return;
      }

      if (pathname === '/api/ceo/chat' && ['GET', 'POST', 'OPTIONS'].includes(req.method ?? '')) {
        await this.handleCeoChat(req, res);
        return;
      }

      // Try to serve static files if staticDir is configured
      if (req.method === 'GET' && this.serveConfig.staticDir) {
        await this.handleStaticFile(pathname, res);
        return;
      }

      // 404 for unknown endpoints
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    }
  }

  /** The warehouse count, the crates the next plane carries and its departure, for the snapshot. */
  private boardSnapshotFields(board: LocalBoard): { warehouse: number; pendingCrates: number; nextDeparture: number | null } {
    const view = boardView(board, { flightMinutes: this.deps.flightMinutes ?? null });
    return { warehouse: view.warehouse, pendingCrates: view.pendingCrates, nextDeparture: view.nextDeparture };
  }

  /** Snapshot of the world now; factory tiers come from the config's `factories` section. */
  private async currentSnapshot(): Promise<ReturnType<typeof buildSnapshot>> {
    const factoryTiers: Record<string, FactoryTier> = {};
    for (const [id, settings] of Object.entries(this.deps.config.factories ?? {})) {
      factoryTiers[id] = settings.tier;
    }
    const live = await this.deps.live?.read();
    const board = this.deps.board;
    if (this.pending) this.pendingState = await this.pending.refresh();
    const waiting = this.pendingState;
    const status = pendingStatus(waiting, this.pending?.detectedAt ?? null);
    return buildSnapshot({
      lines: this.lines,
      lineCount: this.deps.config.caps?.max_concurrent_claude_sessions ?? 1,
      proposals: (this.deps.proposalStore?.list() ?? [])
        .filter((p) => p.status === 'proposed')
        .map((p) => ({ id: p.id, title: p.proposal.title, why: p.proposal.why, buildCount: p.proposal.build.length, build: p.proposal.build, acceptance: p.proposal.acceptance })),
      autoFiled: (this.deps.proposalStore?.autoFiledSince(startOfLocalDay(Date.now())) ?? [])
        .filter((p) => p.issue !== undefined)
        .map((p) => ({ id: p.id, title: p.proposal.title, why: p.proposal.why, buildCount: p.proposal.build.length, build: p.proposal.build, acceptance: p.proposal.acceptance, issue: p.issue })),
      factoryStore: this.deps.factoryStore.getState(),
      usageLimits: this.deps.usageState,
      raiseOptions: this.deps.config.usage.raise_options,
      usageReading: await this.readUsage(),
      factoryIds: [...new Set([...(this.deps.factoryIds ?? []), ...Object.keys(factoryTiers)])],
      escalation: this.deps.ladderConfig.escalation,
      queuedIssues: [],
      activeIssues: live?.activeIssues ?? [],
      openPulls: live?.openPulls,
      needsYouIssues: live?.needsYouIssues,
      issueTitles: live?.issueTitles,
      eventLog: this.deps.eventLog.getAll(),
      ...(this.deps.proposalStore ? { rejectedProposals: this.deps.proposalStore.rejectedCount() } : {}),
      factoryTiers,
      headroomTokensSavedToday: live?.headroomTokensSavedToday ?? 0,
      proxyHealthy: live?.proxyHealthy ?? true,
      ...(board
        ? this.boardSnapshotFields(board)
        : live?.warehouse !== undefined
          ? { warehouse: live.warehouse }
          : {}),
      ...(live?.rescueIssues ? { rescueIssues: live.rescueIssues } : {}),
      ...(this.deps.stateDir && isDraining(this.deps.stateDir)
        ? { draining: { tickets: (live?.activeIssues ?? []).length } }
        : {}),
      ...(waiting.oldestAt !== null
        ? {
            pendingChanges: {
              count: waiting.changes.length,
              urgent: waiting.changes.filter((c) => c.urgency === 'urgent').length,
              oldestAt: waiting.oldestAt,
              due: status.due,
              detectedAt: status.detectedAt ?? waiting.oldestAt,
            },
          }
        : {}),
      ...(this.deps.replay ? { replay: this.deps.replay } : {}),
      nowMs: Date.now(),
    });
  }

  /** The usage file reading; a source that throws reads as unknown rather than failing the snapshot. */
  private async readUsage(): Promise<UsageReading | undefined> {
    if (!this.deps.usageReadings) return undefined;
    try {
      return await this.deps.usageReadings.read();
    } catch (error) {
      console.error('Usage reading error:', error);
      return unknownReading('unreadable');
    }
  }

  /**
   * Stream what is appended to the event log, by position: `genesis run`'s events and the
   * server's own command results alike, so each logged event is sent exactly once.
   */
  private startEventTail(): void {
    this.tailDay = todayUtc();
    this.tailSeen = this.deps.eventLog.getAll().length;
    const pollMs = this.deps.eventPollMs ?? 1000;
    if (pollMs <= 0) return;
    this.tailInterval = setInterval(() => this.drainEventLog(), pollMs);
  }

  /** Broadcast events logged since the last drain. */
  private drainEventLog(): void {
    try {
      // Each UTC day has its own file: a new day is read from the top.
      const day = todayUtc();
      if (day !== this.tailDay) {
        this.tailDay = day;
        this.tailSeen = 0;
      }
      const all = this.deps.eventLog.getAll();
      const fresh = all.slice(this.tailSeen);
      this.tailSeen = all.length;
      for (const event of fresh) {
        const worldEvent = mapEventToWorldEvent(event, (factory, issue) => lineAgentId(this.lines.lineOf(factory, issue) ?? 0));
        if (worldEvent) this.broadcastEvent(worldEvent);
      }
    } catch (error) {
      console.error('Event tail error:', error);
    }
  }

  /** Send JSON, with CORS headers when the caller's origin is allowed (client dev server on another port). */
  private sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const origin = req.headers.origin;
    if (origin && this.isAllowedOrigin(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  }

  /** POST /api/drain {cancel?: true}: asks `genesis run` to drain for a restart, or ends the drain. */
  private async handleDrain(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (!this.isAllowedHost(req.headers.host) || (origin !== undefined && !this.isAllowedOrigin(origin))) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      if (!origin) {
        this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
        return;
      }
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }
    if (!origin) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (!this.deps.stateDir) {
      this.sendJson(req, res, 501, { ok: false, error: 'This server has no state dir to put a lunch break request in' });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > 1024) {
        this.sendJson(req, res, 413, { ok: false, error: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }
    let cancel = false;
    if (chunks.length > 0) {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { cancel?: unknown } | null;
        cancel = body?.cancel === true;
      } catch {
        this.sendJson(req, res, 400, { ok: false, error: 'Invalid JSON' });
        return;
      }
    }
    const { lunch, stateDir } = this.deps;
    try {
      if (cancel) {
        if (lunch) lunch.cancel();
        else clearDrain(stateDir);
      } else if (lunch) {
        await lunch.start('the owner asked for a restart from the console');
      } else {
        requestDrain(stateDir);
      }
    } catch (error) {
      this.sendJson(req, res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.sendJson(req, res, 200, { ok: true, draining: !cancel });
  }

  /** Handle OPTIONS, GET and PUT on /api/config. */
  private async handleConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    // Host must be loopback (blocks DNS rebinding); a present Origin must be too, and PUT requires one.
    if (!this.isAllowedHost(req.headers.host) || (origin !== undefined && !this.isAllowedOrigin(origin))) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }

    if (req.method === 'OPTIONS') {
      if (!origin) {
        this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
        return;
      }
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }

    if (req.method === 'GET') {
      this.sendJson(req, res, 200, {
        config: publicConfig(this.deps.config),
        hotReload: HOT_RELOAD_SECTIONS,
        plan: {
          weeklyLimit: PLAN_WEEKLY_LIMIT,
          fiveHourPause: PLAN_FIVE_HOUR_PAUSE,
          maxWeeklyLimit: MAX_WEEKLY_LIMIT,
        },
      });
      return;
    }

    // PUT
    if (!origin) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (!this.deps.configPath) {
      this.sendJson(req, res, 501, { ok: false, error: 'This server was started without a config file to edit' });
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_CONFIG_BODY_BYTES) {
        this.sendJson(req, res, 413, { ok: false, error: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }

    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      this.sendJson(req, res, 400, { ok: false, error: 'Invalid JSON' });
      return;
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body) || !('changes' in body)) {
      this.sendJson(req, res, 400, {
        ok: false,
        errors: [{ path: 'changes', message: 'is required', kind: 'validation' }],
      });
      return;
    }

    const request = body as ConfigSaveRequest;
    const result = saveConfigPatch(this.deps.configPath, {
      changes: request.changes,
      explicitRaise: request.explicitRaise === true,
    });
    if (!result.ok) {
      this.sendJson(req, res, 400, result);
      return;
    }

    this.applyConfig(result.config, result.applied);
    this.sendJson(req, res, 200, {
      ok: true,
      config: publicConfig(result.config),
      changed: result.changed,
      applied: result.applied,
      restartRequired: result.restartRequired,
    });
  }

  /**
   * Reference board: GET /api/references lists, GET /api/references/<file> serves an image,
   * POST /api/references {filename, data (base64), note?} adds one through a PR.
   */
  private async handleReferences(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const origin = req.headers.origin;
    if (!this.isAllowedHost(req.headers.host) || (origin !== undefined && !this.isAllowedOrigin(origin))) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    const refs = this.deps.references;
    if (!refs) {
      this.sendJson(req, res, 501, { ok: false, error: 'This server was started without a repo for references' });
      return;
    }
    const referencesDir = nodePath.join(refs.repoRoot, ...REFERENCES_REPO_PATH.split('/'));

    if (req.method === 'OPTIONS') {
      if (!origin) {
        this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
        return;
      }
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/references') {
      this.sendJson(req, res, 200, {
        references: new ReferenceStore({ referencesDir }).listReferences(),
        ...(refs.repoUrl ? { repoUrl: refs.repoUrl } : {}),
      });
      return;
    }

    if (req.method === 'GET') {
      // Only files the store lists, so no path can escape the folder.
      let file: string;
      try {
        file = decodeURIComponent(pathname.slice('/api/references/'.length));
      } catch {
        this.sendJson(req, res, 404, { ok: false, error: 'Not found' });
        return;
      }
      const known = new ReferenceStore({ referencesDir }).listReferences().find((r) => r.imageFile === file);
      if (!known) {
        this.sendJson(req, res, 404, { ok: false, error: 'Not found' });
        return;
      }
      const headers: Record<string, string> = {
        'Content-Type': /\.png$/i.test(file) ? 'image/png' : 'image/jpeg',
      };
      if (origin) headers['Access-Control-Allow-Origin'] = origin;
      res.writeHead(200, headers);
      res.end(readFileSync(nodePath.join(referencesDir, file)));
      return;
    }

    if (req.method !== 'POST' || pathname !== '/api/references') {
      this.sendJson(req, res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    if (!origin) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (!refs.github) {
      this.sendJson(req, res, 501, { ok: false, error: 'Adding references needs GitHub access (set GITHUB_TOKEN)' });
      return;
    }

    // Base64 inflates by a third; allow for the JSON around it.
    const maxBody = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + MAX_NOTE_LENGTH * 4 + 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBody) {
        this.sendJson(req, res, 413, { ok: false, error: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }

    let body: { filename?: unknown; data?: unknown; note?: unknown };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      this.sendJson(req, res, 400, { ok: false, error: 'Invalid JSON' });
      return;
    }
    if (typeof body !== 'object' || body === null || typeof body.filename !== 'string' || typeof body.data !== 'string') {
      this.sendJson(req, res, 400, { ok: false, error: 'filename and data (base64) are required' });
      return;
    }
    if (body.note !== undefined && typeof body.note !== 'string') {
      this.sendJson(req, res, 400, { ok: false, error: 'note must be a string' });
      return;
    }

    try {
      const result = await addReferenceWithPR(
        { filename: body.filename, data: Buffer.from(body.data, 'base64') },
        {
          note: body.note,
          repoRoot: refs.repoRoot,
          github: refs.github,
          gitRunner: refs.gitRunner ?? spawnGitRunner,
          baseBranch: refs.baseBranch,
        },
      );
      this.sendJson(req, res, 200, { ok: true, ...result });
    } catch (error) {
      this.sendJson(req, res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Swap in a saved config. Sections outside HOT_RELOAD_SECTIONS are reported, not applied. */
  private applyConfig(config: ServeDependencies['config'], applied: string[]): void {
    const previous = this.deps.config;
    this.deps.config = config;
    this.deps.ladderConfig = {
      ...this.deps.ladderConfig,
      escalation: config.escalation,
      tiers: config.tiers,
      roles: config.roles,
    };
    // A limit the owner raised by hand stays; only a limit still at the old default follows the new one.
    if (
      applied.includes('usage') &&
      this.deps.usageState.weeklyLimit === previous.usage.weekly_limit_default
    ) {
      this.deps.usageState.weeklyLimit = config.usage.weekly_limit_default;
    }
    this.deps.onConfigReload?.(config, applied);
  }

  /** Handle POST /api/commands. */
  private async handleCommand(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Check origin
    const origin = req.headers.origin;
    if (!this.isAllowedOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Origin not allowed' }));
      return;
    }

    // Read body
    return new Promise<void>((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('end', async () => {
        try {
          const body = Buffer.concat(chunks).toString('utf-8');
          const parsed = JSON.parse(body) as unknown;

          // Validate it's an object with a type property
          if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid command: missing type' }));
            resolve();
            return;
          }

          const cmd = parsed as WorldCommand;

          // Validate command type is known
          const validTypes = [
            'factory.open', 'factory.close', 'factory.openAll', 'factory.closeAll',
            'usage.raiseLimit', 'usage.keepClosed',
            'needsYou.retry', 'needsYou.dismiss',
            'approval.approve', 'approval.deny',
            'ceo.approve', 'ceo.reject',
          ];
          if (!validTypes.includes(cmd.type)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Unknown command type' }));
            resolve();
            return;
          }

          const result = await handleCommand(cmd, {
            config: this.deps.config,
            factoryStore: this.deps.factoryStore,
            eventLog: this.deps.eventLog,
            usageState: this.deps.usageState,
            ladderConfig: this.deps.ladderConfig,
            approvals: this.deps.approvals,
            github: this.deps.github,
            proposalStore: this.deps.proposalStore,
          });

          if (result.ok) {
            // The command logged its events; stream them (and anything else new) now.
            this.drainEventLog();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, events: result.events }));
          } else {
            // 409 for a state conflict, 404 for an unknown approval, 503 with no approvals service, else 400.
            const statusByReason: Record<string, number> = {
              factory_not_closed: 409,
              already_decided: 409,
              request_unknown: 404,
              approvals_unavailable: 503,
              proposal_not_found: 404,
              github_unavailable: 503,
              proposals_unavailable: 503,
            };
            const statusCode = statusByReason[result.error.reason] ?? 400;
            res.writeHead(statusCode, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: result.error }));
          }
        } catch (err) {
          // Check if it's a JSON parse error or unknown command type
          const isJsonError = err instanceof SyntaxError;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          const message = isJsonError ? 'Invalid JSON' : 'Invalid command';
          res.end(JSON.stringify({ ok: false, error: message }));
        }
        resolve();
      });
      req.on('error', () => {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Request error' }));
        resolve();
      });
    });
  }

  /**
   * CEO chat: GET /api/ceo/chat returns the stored conversation; POST /api/ceo/chat {message}
   * answers with `roles.ceo_chat` (a planning request files proposals through the planner).
   * Same origin rules as the other write endpoints: a loopback Host (the LAN gateway presents
   * one) and a loopback Origin, which a POST must send.
   */
  private async handleCeoChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (
      !this.isAllowedHost(req.headers.host) ||
      (origin !== undefined && !this.isAllowedOrigin(origin)) ||
      (req.method === 'POST' && origin === undefined)
    ) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin ?? '',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }

    const { chatStore, provider } = this.deps;
    if (!chatStore || !provider) {
      this.sendJson(req, res, 501, { ok: false, error: 'CEO chat is not available on this server' });
      return;
    }

    if (req.method === 'GET') {
      this.sendJson(req, res, 200, { ok: true, messages: chatStore.list() });
      return;
    }

    // A message is at most MAX_CHAT_MESSAGE_LENGTH characters; allow for UTF-8 and the JSON around it.
    const maxBody = MAX_CHAT_MESSAGE_LENGTH * 4 + 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBody) {
        this.sendJson(req, res, 413, { ok: false, error: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }

    let body: { message?: unknown };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      this.sendJson(req, res, 400, { ok: false, error: 'Invalid JSON' });
      return;
    }
    const message = typeof body === 'object' && body !== null && typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      this.sendJson(req, res, 400, { ok: false, error: 'message is required' });
      return;
    }
    if (message.length > MAX_CHAT_MESSAGE_LENGTH) {
      this.sendJson(req, res, 400, { ok: false, error: `message is longer than ${MAX_CHAT_MESSAGE_LENGTH} characters` });
      return;
    }

    try {
      const answer = await chatStore.exclusive(async () => {
        const snapshot = await this.currentSnapshot();
        const open = await this.openTickets(snapshot);
        const openIssues = open.titles;
        return answerChat({
          provider,
          config: this.deps.config,
          store: chatStore,
          context: chatContext(snapshot, open.lines, this.deps.proposalStore?.pendingTitles() ?? [], this.crew()),
          message,
          proposals: this.deps.proposalStore,
          planContext: async () => ({ ...(await this.planContext(snapshot, openIssues)), openTickets: open.lines }),
          greybox: this.deps.greybox,
          reviews: this.deps.reviews,
          specs: this.deps.specs,
        });
      });
      this.sendJson(req, res, 200, { ok: true, reply: answer.reply, proposals: answer.proposals, messages: answer.messages });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.sendJson(req, res, 502, { ok: false, error: `The CEO could not answer: ${text}` });
    }
  }

  /**
   * The staff board: GET /api/staff (working agents and recent sessions), GET /api/staff/<id>?after=<lineId>
   * (one session and its log lines after the cursor). `genesis run` writes them to the board
   * database (src/staff). Same origin rules as /api/board; GET only; 404 without a local board.
   */
  private handleStaff(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    const board = this.deps.board;
    if (!board) {
      this.sendJson(req, res, 404, { ok: false, error: 'This server has no local board' });
      return;
    }
    const origin = req.headers.origin;
    if (!this.isAllowedHost(req.headers.host) || (origin !== undefined && !this.isAllowedOrigin(origin))) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (req.method !== 'GET') {
      this.sendJson(req, res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    this.staffLog ??= new StaffLog({ db: board.database });

    if (pathname === '/api/staff') {
      this.sendJson(req, res, 200, this.staffLog.view());
      return;
    }
    const match = /^\/api\/staff\/(s-\d+)$/.exec(pathname);
    const after = Number(new URL(req.url || '/', 'http://localhost').searchParams.get('after') ?? '');
    const detail = match ? this.staffLog.detail(match[1]!, Number.isFinite(after) && after > 0 ? after : undefined) : undefined;
    if (!detail) {
      this.sendJson(req, res, 404, { ok: false, error: 'Not found' });
      return;
    }
    this.sendJson(req, res, 200, detail);
  }

  /**
   * The local board: GET /api/board (columns, warehouse, next flight), GET /api/board/<n>
   * (a ticket with its comments), POST /api/board {action: 'add', title, body?, idea?} or
   * {action: 'move', number, to}. Same origin rules as the CEO chat: a loopback Host and a
   * loopback Origin, which a POST must send. 404 when the server has no board.
   */
  private async handleBoard(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const board = this.deps.board;
    if (!board) {
      this.sendJson(req, res, 404, { ok: false, error: 'This server has no local board' });
      return;
    }
    const origin = req.headers.origin;
    if (
      !this.isAllowedHost(req.headers.host) ||
      (origin !== undefined && !this.isAllowedOrigin(origin)) ||
      (req.method === 'POST' && origin === undefined)
    ) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin ?? '',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/board') {
      this.sendJson(req, res, 200, boardView(board, { flightMinutes: this.deps.flightMinutes ?? null }));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/board/archive') {
      const q = new URL(req.url ?? '', 'http://localhost').searchParams.get('q') ?? '';
      this.sendJson(req, res, 200, { items: archiveView(board, q) });
      return;
    }

    if (req.method === 'GET') {
      const match = /^\/api\/board\/(\d+)$/.exec(pathname);
      const ticket = match ? ticketDetail(board, Number(match[1])) : undefined;
      if (!ticket) {
        this.sendJson(req, res, 404, { ok: false, error: 'Not found' });
        return;
      }
      this.sendJson(req, res, 200, ticket);
      return;
    }

    if (req.method !== 'POST' || pathname !== '/api/board') {
      this.sendJson(req, res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }

    // A title and details at their longest; allow for UTF-8 and the JSON around them.
    const maxBody = (MAX_TICKET_TITLE_LENGTH + MAX_TICKET_BODY_LENGTH) * 4 + 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBody) {
        this.sendJson(req, res, 413, { ok: false, error: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }

    let body: { action?: unknown; title?: unknown; body?: unknown; idea?: unknown; number?: unknown; to?: unknown };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      this.sendJson(req, res, 400, { ok: false, error: 'Invalid JSON' });
      return;
    }
    if (typeof body !== 'object' || body === null) {
      this.sendJson(req, res, 400, { ok: false, error: 'action is required' });
      return;
    }

    if (body.action === 'add') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        this.sendJson(req, res, 400, { ok: false, error: 'title is required' });
        return;
      }
      if (title.length > MAX_TICKET_TITLE_LENGTH) {
        this.sendJson(req, res, 400, { ok: false, error: `title is longer than ${MAX_TICKET_TITLE_LENGTH} characters` });
        return;
      }
      if (body.body !== undefined && typeof body.body !== 'string') {
        this.sendJson(req, res, 400, { ok: false, error: 'body must be a string' });
        return;
      }
      const details = (body.body ?? '').trim();
      if (details.length > MAX_TICKET_BODY_LENGTH) {
        this.sendJson(req, res, 400, { ok: false, error: `details are longer than ${MAX_TICKET_BODY_LENGTH} characters` });
        return;
      }
      const ticket = addOwnerTicket(board, { title, body: details, idea: body.idea === true });
      this.sendJson(req, res, 200, { ok: true, ticket: ticketDetail(board, ticket.number) });
      return;
    }

    if (body.action === 'move') {
      if (typeof body.number !== 'number' || !Number.isInteger(body.number) || !isMoveTarget(body.to)) {
        this.sendJson(req, res, 400, { ok: false, error: 'move needs a ticket number and to: ideas, backlog, parked or rejected' });
        return;
      }
      try {
        moveTicket(board, body.number, body.to, { signedOff: this.deps.greybox?.signedOff() ?? false });
      } catch (error) {
        const status = error instanceof GitHubNotFoundError ? 404 : error instanceof GitHubValidationError ? 400 : 500;
        this.sendJson(req, res, status, { ok: false, error: error instanceof Error ? error.message : String(error) });
        return;
      }
      this.sendJson(req, res, 200, { ok: true, ticket: ticketDetail(board, body.number) });
      return;
    }

    this.sendJson(req, res, 400, { ok: false, error: "action must be 'add' or 'move'" });
  }

  /** The review inbox (src/review): same host/origin rules as /api/board; 404 without a store. */
  private async handleReviews(req: IncomingMessage, res: ServerResponse, pathname: string, url: URL): Promise<void> {
    const store = this.deps.reviews;
    if (!store) {
      this.sendJson(req, res, 404, { ok: false, error: 'This server has no review inbox' });
      return;
    }
    const origin = req.headers.origin;
    if (
      !this.isAllowedHost(req.headers.host) ||
      (origin !== undefined && !this.isAllowedOrigin(origin)) ||
      (req.method === 'POST' && origin === undefined)
    ) {
      this.sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin ?? '',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
      res.end();
      return;
    }
    await handleReviewRoute(req, res, pathname, url, store, (status, body) => this.sendJson(req, res, status, body));
  }

  private headroomDayCache: { at: number; day: HeadroomDay | null } | undefined;

  /** Today's savings from the Headroom proxy, cached for 10 s (the tile polls every 30 s). */
  private async headroomDay(): Promise<HeadroomDay | null> {
    // Only when serve wires the proxy fetch in (tests never reach a real proxy).
    const proxy = this.deps.config.compression?.proxy;
    const fetchImpl = this.deps.headroomFetch;
    if (!proxy || !fetchImpl) return null;
    const now = Date.now();
    if (this.headroomDayCache && now - this.headroomDayCache.at < 10_000) return this.headroomDayCache.day;
    const day = await fetchHeadroomDay(proxy, fetchImpl, now);
    this.headroomDayCache = { at: now, day };
    return day;
  }

  /** Who is working, for the CEO chat; undefined without a local board (or if it cannot be read). */
  private crew(): { staff: StaffView; maxParallel?: number } | undefined {
    const board = this.deps.board;
    if (!board) return undefined;
    try {
      this.staffLog ??= new StaffLog({ db: board.database });
      return { staff: this.staffLog.view(), maxParallel: this.deps.config.caps?.max_concurrent_claude_sessions };
    } catch {
      return undefined;
    }
  }

  /**
   * Open tickets from the tracker: titles (for the duplicate check) and lines with their board
   * column (for the CEO to read). Without a tracker (or when it fails), the titles the snapshot knows.
   */
  private async openTickets(snapshot: ReturnType<typeof buildSnapshot>): Promise<{ titles: string[]; lines: string[] }> {
    const fallback = Object.values(snapshot.issueTitles ?? {});
    if (!this.deps.github) return { titles: fallback, lines: fallback };
    try {
      const issues = await this.deps.github.listOpenIssues();
      return { titles: issues.map((issue) => issue.title), lines: issues.map((issue) => ticketLine(issue)) };
    } catch {
      return { titles: fallback, lines: fallback };
    }
  }

  /** What the planner reads for a chat planning request: the same inputs as the scheduled planner. */
  private async planContext(snapshot: ReturnType<typeof buildSnapshot>, openIssueTitles: string[]): Promise<PlanContext> {
    const repoRoot = this.deps.references?.repoRoot ?? process.cwd();
    let roadmap = '';
    try {
      roadmap = readFileSync(nodePath.join(repoRoot, 'docs', 'roadmap.md'), 'utf-8');
    } catch {
      // No roadmap: the planner's prompt says "(empty)".
    }
    let mergedPrTitles: string[] = [];
    try {
      const log = await spawnGitRunner(['log', '-n', '20', '--format=%s'], { cwd: repoRoot });
      if (log.exitCode === 0) mergedPrTitles = log.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    } catch {
      // Not a git checkout: no recent work in the context.
    }
    const titles = snapshot.issueTitles ?? {};
    const needsYou = snapshot.factories
      .flatMap((f) => f.needsYou ?? [])
      .map((n) => (titles[String(n)] ? `#${n}: ${titles[String(n)]}` : `#${n}`));
    return { roadmap, openIssueTitles, mergedPrTitles, needsYou, doneTitles: this.deps.board?.doneTitles() ?? [],
      factoryHealth: factoryHealthLines(this.deps.eventLog, Date.now()),
      pendingChanges: pendingChangeLines(this.pendingState),
    };
  }

  /** Handle WebSocket connection. */
  private async handleWebSocket(ws: WebSocket): Promise<void> {
    this.listeners.add(ws);

    // Send hello with current snapshot
    try {
      const snapshot = await this.currentSnapshot();
      ws.send(JSON.stringify({ type: 'hello', snapshot }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ws.send(JSON.stringify({ type: 'error', message }));
      ws.close();
      this.listeners.delete(ws);
      return;
    }

    ws.on('close', () => {
      this.listeners.delete(ws);
    });

    ws.on('error', (error: Error) => {
      console.error('WebSocket error:', error);
      this.listeners.delete(ws);
    });
  }

  /** Start heartbeat for all WebSocket listeners. */
  private startHeartbeat(): void {
    this.heartbeatInterval = setInterval(() => {
      for (const ws of this.listeners) {
        if (ws.readyState === 1) { // 1 = OPEN
          ws.send(JSON.stringify({ type: 'heartbeat' }));
        }
      }
    }, 15000); // 15 seconds
  }

  /** Broadcast event to all WebSocket listeners. */
  broadcastEvent(event: WorldEvent): void {
    const msg = JSON.stringify({ type: 'event', event });
    for (const ws of this.listeners) {
      if (ws.readyState === 1) { // 1 = OPEN
        ws.send(msg);
      }
    }
  }

  /** Serve static files from staticDir. */
  private async handleStaticFile(pathname: string, res: ServerResponse): Promise<void> {
    if (!this.serveConfig.staticDir) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const resolvedPath = resolveStaticPath(this.serveConfig.staticDir, pathname);
    if (resolvedPath === null) {
      // Path traversal attempt
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    try {
      const stats = statSync(resolvedPath);

      if (stats.isDirectory()) {
        // Try to serve index.html for directories
        const indexPath = nodePath.join(resolvedPath, 'index.html');
        try {
          const content = readFileSync(indexPath);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(content);
          return;
        } catch {
          // Directory exists but no index.html
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }
      }

      if (stats.isFile()) {
        // Read as bytes: images and other binary assets must not be decoded as UTF-8.
        const content = readFileSync(resolvedPath);
        const ext = resolvedPath.toLowerCase();
        let contentType = 'text/plain; charset=utf-8';

        if (ext.endsWith('.html')) {
          contentType = 'text/html; charset=utf-8';
        } else if (ext.endsWith('.css')) {
          contentType = 'text/css; charset=utf-8';
        } else if (ext.endsWith('.js')) {
          contentType = 'application/javascript; charset=utf-8';
        } else if (ext.endsWith('.webmanifest')) {
          contentType = 'application/manifest+json; charset=utf-8';
        } else if (ext.endsWith('.json')) {
          contentType = 'application/json; charset=utf-8';
        } else if (ext.endsWith('.svg')) {
          contentType = 'image/svg+xml; charset=utf-8';
        } else if (ext.endsWith('.png')) {
          contentType = 'image/png';
        } else if (ext.endsWith('.jpg') || ext.endsWith('.jpeg')) {
          contentType = 'image/jpeg';
        } else if (ext.endsWith('.gif')) {
          contentType = 'image/gif';
        } else if (ext.endsWith('.ico')) {
          contentType = 'image/x-icon';
        }

        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    } catch {
      // File not found or other error
      // Try serving index.html as fallback for SPA
      try {
        const indexPath = nodePath.resolve(this.serveConfig.staticDir, 'index.html');
        const indexStats = statSync(indexPath);
        if (indexStats.isFile()) {
          const content = readFileSync(indexPath);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(content);
          return;
        }
      } catch {
        // index.html doesn't exist either
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    }
  }

  /** Check the Host header names a loopback host (any port). */
  private isAllowedHost(host: string | undefined): boolean {
    if (!host) return false;
    try {
      const hostname = new URL(`http://${host}`).hostname;
      return hostname === '127.0.0.1' || hostname === 'localhost';
    } catch {
      return false;
    }
  }

  /** Check if origin is allowed. */
  private isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) {
      return false;
    }
    try {
      const url = new URL(origin);
      const hostname = url.hostname;
      return hostname === '127.0.0.1' || hostname === 'localhost';
    } catch {
      return false;
    }
  }
}
