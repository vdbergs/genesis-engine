/**
 * ApprovalStore: approval requests persisted to a JSON file in the state directory.
 *
 * The server, the `genesis approvals` CLI and the notifier are separate
 * processes, so every read goes back to disk and every write is atomic
 * (temp file, then rename). A request can be decided once.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, DecisionVia } from './types.js';

export interface ApprovalStoreOptions {
  stateDir: string;
  /** File name (defaults to 'approvals.json'). */
  filename?: string;
}

export interface DecisionInput {
  decision: 'approve' | 'deny';
  decidedBy: string;
  via: DecisionVia;
  note?: string;
  /** Decision time in epoch ms (defaults to now). */
  at?: number;
}

export type DecideResult =
  | { ok: true; request: ApprovalRequest }
  | { ok: false; reason: 'not_found' | 'already_decided'; request?: ApprovalRequest };

export type NewApproval = Omit<ApprovalRequest, 'id' | 'status' | 'createdAt'> & {
  createdAt?: number;
};

interface StoreFile {
  requests: Record<string, ApprovalRequest>;
}

export class ApprovalStore {
  private readonly filePath: string;

  constructor(options: ApprovalStoreOptions) {
    this.filePath = join(options.stateDir, options.filename ?? 'approvals.json');
  }

  private load(): StoreFile {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoreFile>;
      if (parsed && typeof parsed.requests === 'object' && parsed.requests !== null) {
        return { requests: parsed.requests };
      }
      console.warn(`Approvals file ${this.filePath} is malformed, treating it as empty`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to read approvals from ${this.filePath}: ${String(error)}`);
      }
    }
    return { requests: {} };
  }

  private save(file: StoreFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  /** Add a pending request. */
  create(input: NewApproval): ApprovalRequest {
    const file = this.load();
    const request: ApprovalRequest = {
      ...input,
      id: `apr-${randomUUID().slice(0, 8)}`,
      status: 'pending',
      createdAt: input.createdAt ?? Date.now(),
    };
    file.requests[request.id] = request;
    this.save(file);
    return request;
  }

  get(id: string): ApprovalRequest | undefined {
    return this.load().requests[id];
  }

  /** Requests oldest first, optionally filtered. */
  list(filter: { status?: ApprovalRequest['status']; factory?: string } = {}): ApprovalRequest[] {
    return Object.values(this.load().requests)
      .filter((r) => (filter.status ? r.status === filter.status : true))
      .filter((r) => (filter.factory ? r.factory === filter.factory : true))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Record the owner's decision on a pending request. */
  decide(id: string, input: DecisionInput): DecideResult {
    const file = this.load();
    const request = file.requests[id];
    if (!request) return { ok: false, reason: 'not_found' };
    if (request.status !== 'pending') return { ok: false, reason: 'already_decided', request };

    request.status = input.decision === 'approve' ? 'approved' : 'denied';
    request.decidedAt = input.at ?? Date.now();
    request.decidedBy = input.decidedBy;
    request.via = input.via;
    if (input.note) request.note = input.note;
    this.save(file);
    return { ok: true, request };
  }
}
