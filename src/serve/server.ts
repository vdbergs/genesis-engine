/**
 * HTTP server: snapshot, events, commands, health endpoints.
 *
 * Listens on 127.0.0.1 only, refuses 0.0.0.0. WebSocket sends hello + heartbeat.
 * Commands are validated against origin (127.0.0.1 or localhost only).
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { buildSnapshot } from '../world/snapshot.js';
import { handleCommand } from '../world/commands.js';
import type { WorldEvent, WorldCommand } from '../world/index.js';
import type { ServeConfig, ServeDependencies } from './types.js';

/** Server implementation. */
export class GenesisServer {
  private server: ReturnType<typeof createServer> | null = null;
  private wss: WebSocketServer | null = null;
  private listeners: Set<WebSocket> = new Set();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(
    private serveConfig: ServeConfig,
    private deps: ServeDependencies,
  ) {}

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

    this.server = createServer((req, res) => this.handleRequest(req, res));
    this.wss = new WebSocketServer({ noServer: true });

    // Handle WebSocket upgrade
    this.server.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/api/events') {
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

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    // Close all WebSocket connections
    for (const ws of this.listeners) {
      ws.close();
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
        const snapshot = await buildSnapshot({
          factoryStore: this.deps.factoryStore.getState(),
          usageLimits: this.deps.usageState,
          escalation: this.deps.ladderConfig.escalation,
          queuedIssues: [],
          activeIssues: [],
          eventLog: this.deps.eventLog.getAll(),
          factoryTiers: { default: 'silver' },
          headroomTokensSavedToday: 0,
          proxyHealthy: true,
          nowMs: Date.now(),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(snapshot));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: this.deps.version }));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/commands') {
        await this.handleCommand(req, res);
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

  /** Handle POST /api/commands. */
  private async handleCommand(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Check origin
    const origin = req.headers.origin || req.headers.host;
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
          const cmd = JSON.parse(body) as WorldCommand;
          const result = await handleCommand(cmd, {
            config: this.deps.config,
            factoryStore: this.deps.factoryStore,
            eventLog: this.deps.eventLog,
            usageState: this.deps.usageState,
            ladderConfig: this.deps.ladderConfig,
          });

          if (result.ok) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, events: result.events }));
          } else {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: result.error }));
          }
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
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

  /** Handle WebSocket connection. */
  private async handleWebSocket(ws: WebSocket): Promise<void> {
    this.listeners.add(ws);

    // Send hello with current snapshot
    try {
      const snapshot = await buildSnapshot({
        factoryStore: this.deps.factoryStore.getState(),
        usageLimits: this.deps.usageState,
        escalation: this.deps.ladderConfig.escalation,
        queuedIssues: [],
        activeIssues: [],
        eventLog: this.deps.eventLog.getAll(),
        factoryTiers: { 'default': 'silver' },
        headroomTokensSavedToday: 0,
        proxyHealthy: true,
        nowMs: Date.now(),
      });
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

  /** Check if origin is allowed. */
  private isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) {
      return false;
    }
    // Allow 127.0.0.1 or localhost
    return origin.includes('127.0.0.1') || origin.includes('localhost');
  }
}
