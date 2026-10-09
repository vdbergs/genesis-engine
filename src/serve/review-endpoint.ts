import type { IncomingMessage, ServerResponse } from 'node:http';
import { ReviewError, REVIEW_MAX_NOTE_LENGTH, type ReviewDecision, type ReviewStore } from '../review/index.js';

/** The file a review request carries is untrusted: served sandboxed, never sniffed, no network. */
const FILE_CSP = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'";

type Send = (status: number, body: unknown) => void;

/**
 * The review inbox routes. The caller has already checked Host and Origin (as for /api/board).
 *   GET /api/reviews                     {open, count}
 *   GET /api/reviews/archive?offset&limit {items, total}
 *   GET /api/reviews/<id>                one request with its file names
 *   GET /api/reviews/<id>/files/<name>   one file, sandboxed
 *   POST /api/reviews/<id>               {decision: approve | changes | dismiss, note?}
 */
export async function handleReviewRoute(req: IncomingMessage, res: ServerResponse, pathname: string, url: URL, store: ReviewStore, send: Send): Promise<void> {
  if (req.method === 'GET' && pathname === '/api/reviews') {
    const open = store.listOpen();
    send(200, { open, count: open.length });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/reviews/archive') {
    send(200, store.listArchive({ offset: Number(url.searchParams.get('offset')) || 0, limit: Number(url.searchParams.get('limit')) || undefined }));
    return;
  }

  const file = /^\/api\/reviews\/(\d+)\/files\/([^/]+)$/.exec(pathname);
  if (req.method === 'GET' && file) {
    let name: string;
    try {
      name = decodeURIComponent(file[2]!);
    } catch {
      send(404, { ok: false, error: 'Not found' });
      return;
    }
    const found = store.readFile(Number(file[1]), name);
    if (!found) {
      send(404, { ok: false, error: 'Not found' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': found.contentType,
      'Content-Length': found.data.length,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': FILE_CSP,
      'Cache-Control': 'no-store',
    });
    res.end(found.data);
    return;
  }

  const one = /^\/api\/reviews\/(\d+)$/.exec(pathname);
  if (!one) {
    send(404, { ok: false, error: 'Not found' });
    return;
  }
  const id = Number(one[1]);

  if (req.method === 'GET') {
    const request = store.get(id);
    if (!request) send(404, { ok: false, error: 'Not found' });
    else send(200, request);
    return;
  }
  if (req.method !== 'POST') {
    send(405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const maxBody = REVIEW_MAX_NOTE_LENGTH * 4 + 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBody) {
      send(413, { ok: false, error: 'Request body too large' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  }
  let body: { decision?: unknown; note?: unknown };
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    send(400, { ok: false, error: 'Invalid JSON' });
    return;
  }
  if (typeof body !== 'object' || body === null) {
    send(400, { ok: false, error: 'decision is required' });
    return;
  }
  if (body.decision !== 'approve' && body.decision !== 'changes' && body.decision !== 'dismiss') {
    send(400, { ok: false, error: "decision must be 'approve', 'changes' or 'dismiss'" });
    return;
  }
  if (body.note !== undefined && typeof body.note !== 'string') {
    send(400, { ok: false, error: 'note must be a string' });
    return;
  }
  try {
    send(200, { ok: true, request: store.answer(id, { decision: body.decision as ReviewDecision, note: body.note }) });
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error;
    const status = error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : 400;
    send(status, { ok: false, error: error.message });
  }
}
