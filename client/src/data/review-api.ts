import { DEFAULT_SERVER, type ApiOptions } from './api';

export type ReviewStatus = 'open' | 'approved' | 'changes_requested' | 'dismissed' | 'archived';
export type ReviewDecision = 'approve' | 'changes' | 'dismiss';

/** A review request, as `GET /api/reviews` lists it (see src/review/store.ts). */
export interface ReviewRequest {
  id: number;
  ticket: number | null;
  fromRole: string;
  fromModel: string;
  title: string;
  question: string;
  status: ReviewStatus;
  answer: string | null;
  files: string[];
  /** Epoch ms. */
  createdAt: number;
  answeredAt: number | null;
  archivedAt: number | null;
}

export interface ReviewArchivePage {
  items: ReviewRequest[];
  total: number;
}

export type ReviewOutcome = { ok: true; request: ReviewRequest } | { ok: false; error: string };

/** What the Reviews panel needs from a backend: the real server or the fixture. */
export interface ReviewApi {
  /** Open requests, newest first. */
  list(): Promise<ReviewRequest[]>;
  archive(page?: { offset?: number; limit?: number }): Promise<ReviewArchivePage>;
  get(id: number): Promise<ReviewRequest>;
  /** Where to load one visual from; untrusted content, shown as an image or in a sandboxed iframe. */
  fileUrl(id: number, name: string): string;
  /** Resolve with the server's verdict, including a refusal; reject only if it cannot be reached. */
  answer(id: number, decision: ReviewDecision, note?: string): Promise<ReviewOutcome>;
}

/** Typed client for `/api/reviews` on `genesis serve`. */
export class ServerReviewApi implements ReviewApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async list(): Promise<ReviewRequest[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/reviews`);
    if (res.status === 404) throw new Error('This server has no review inbox (tracker: local)');
    if (!res.ok) throw new Error(`reviews failed: HTTP ${res.status}`);
    return ((await res.json()) as { open: ReviewRequest[] }).open;
  }

  async archive(page: { offset?: number; limit?: number } = {}): Promise<ReviewArchivePage> {
    const query = new URLSearchParams({ offset: String(page.offset ?? 0), limit: String(page.limit ?? 20) });
    const res = await this.fetchImpl(`${this.baseUrl}/api/reviews/archive?${query}`);
    if (!res.ok) throw new Error(`review archive failed: HTTP ${res.status}`);
    return (await res.json()) as ReviewArchivePage;
  }

  async get(id: number): Promise<ReviewRequest> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/reviews/${id}`);
    if (!res.ok) throw new Error(res.status === 404 ? `Review request ${id} is gone` : `review failed: HTTP ${res.status}`);
    return (await res.json()) as ReviewRequest;
  }

  fileUrl(id: number, name: string): string {
    return `${this.baseUrl}/api/reviews/${id}/files/${encodeURIComponent(name)}`;
  }

  async answer(id: number, decision: ReviewDecision, note?: string): Promise<ReviewOutcome> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/reviews/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision, note }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; request?: ReviewRequest; error?: unknown } | null;
    if (!res.ok || !body?.ok || !body.request) {
      return { ok: false, error: typeof body?.error === 'string' ? body.error : `The inbox did not answer (HTTP ${res.status})` };
    }
    return { ok: true, request: body.request };
  }
}

// A 1x1 PNG, and a small HTML mock-up, both inline so fixture mode needs no server.
const PNG_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const HTML_MOCKUP =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent('<!doctype html><body style="font-family:sans-serif"><h1>Mock-up</h1><p>A sandboxed page.</p></body>');

/** Fixture mode: an inbox kept in memory, so the panel can be tried with no server. */
export class FixtureReviewApi implements ReviewApi {
  private readonly requests: ReviewRequest[];

  constructor(now: number = Date.now()) {
    const min = 60_000;
    const r = (id: number, title: string, extra: Partial<ReviewRequest>): ReviewRequest => ({
      id,
      ticket: null,
      fromRole: 'worker',
      fromModel: 'sonnet',
      title,
      question: '',
      status: 'open',
      answer: null,
      files: [],
      createdAt: now - id * min,
      answeredAt: null,
      archivedAt: null,
      ...extra,
    });
    this.requests = [
      r(3, 'Does this layout read well on the phone?', { ticket: 233, question: 'Is the list too dense?', files: ['phone.png'] }),
      r(2, 'Mock-up: the review sheet', { ticket: 231, fromRole: 'ceo', fromModel: 'opus', question: 'Confirm this mock-up before I build it.', files: ['mockup.html'] }),
      r(1, 'Which diagram do you prefer?', { question: 'Pick one, or tell me what is missing.', files: ['a.png', 'b.png'] }),
    ];
  }

  list(): Promise<ReviewRequest[]> {
    return Promise.resolve(structuredClone(this.requests.filter((x) => x.status === 'open')));
  }

  archive(page: { offset?: number; limit?: number } = {}): Promise<ReviewArchivePage> {
    const all = this.requests.filter((x) => x.status !== 'open').sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0));
    const offset = page.offset ?? 0;
    return Promise.resolve(structuredClone({ items: all.slice(offset, offset + (page.limit ?? 20)), total: all.length }));
  }

  get(id: number): Promise<ReviewRequest> {
    const found = this.requests.find((x) => x.id === id);
    return found ? Promise.resolve(structuredClone(found)) : Promise.reject(new Error(`Review request ${id} is gone`));
  }

  fileUrl(_id: number, name: string): string {
    return name.endsWith('.html') ? HTML_MOCKUP : PNG_PIXEL;
  }

  answer(id: number, decision: ReviewDecision, note?: string): Promise<ReviewOutcome> {
    const found = this.requests.find((x) => x.id === id);
    if (!found) return Promise.resolve({ ok: false, error: 'no such review request' });
    if (found.status !== 'open') return Promise.resolve({ ok: false, error: `this request is already ${found.status}` });
    const text = (note ?? '').trim();
    if (decision === 'changes' && !text) return Promise.resolve({ ok: false, error: 'say what to change' });
    const now = Date.now();
    found.answer = text || null;
    found.answeredAt = now;
    // A request with a ticket stays answered until the ticket closes; with none it is archived at once.
    found.status = found.ticket === null ? 'archived' : decision === 'approve' ? 'approved' : decision === 'changes' ? 'changes_requested' : 'dismissed';
    if (found.status === 'archived') found.archivedAt = now;
    return Promise.resolve({ ok: true, request: structuredClone(found) });
  }
}
