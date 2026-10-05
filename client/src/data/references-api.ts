import { DEFAULT_SERVER, type ApiOptions } from './api';

/** Where a reference is: new (brief is a stub) → briefed (CEO wrote it) → applied. */
export type ReferenceStatus = 'new' | 'briefed' | 'applied';

/** A reference on the board, as `GET /api/references` lists it. */
export interface ReferenceItem {
  number: number;
  name: string;
  status: ReferenceStatus;
  addedAt: string;
  issueNumbers: number[];
  imageFile: string;
  briefFile: string;
}

export interface ReferenceList {
  references: ReferenceItem[];
  /** The GitHub repo, so issue numbers can be links. */
  repoUrl?: string;
}

/** What the server answers after adding a reference: the PR and the CEO's follow-up issue. */
export type AddReferenceOutcome =
  | {
      ok: true;
      number: number;
      name: string;
      prNumber: number;
      issueNumber: number;
      message: string;
    }
  | { ok: false; error: string };

export interface AddReferenceRequest {
  filename: string;
  /** Image bytes, base64. */
  data: string;
  note?: string;
}

/** What the References panel needs from a backend: the real server or the fake one. */
export interface ReferencesApi {
  list(): Promise<ReferenceList>;
  /** Resolves with the server's verdict, including a refusal; rejects only if it cannot be reached. */
  add(request: AddReferenceRequest): Promise<AddReferenceOutcome>;
  imageUrl(ref: ReferenceItem): string;
}

/** Typed client for `/api/references` on `genesis serve`. */
export class ServerReferencesApi implements ReferencesApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async list(): Promise<ReferenceList> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/references`);
    if (!res.ok) throw new Error(`references failed: HTTP ${res.status}`);
    return (await res.json()) as ReferenceList;
  }

  async add(request: AddReferenceRequest): Promise<AddReferenceOutcome> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/references`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    const body = (await res.json().catch(() => null)) as AddReferenceOutcome | null;
    if (!res.ok || !body) {
      const error = body && !body.ok ? body.error : `add failed: HTTP ${res.status}`;
      return { ok: false, error };
    }
    return body;
  }

  imageUrl(ref: ReferenceItem): string {
    return `${this.baseUrl}/api/references/${encodeURIComponent(ref.imageFile)}`;
  }
}

/** Fixture mode: a board kept in memory, so the panel can be tried with no server. */
export class FixtureReferencesApi implements ReferencesApi {
  private readonly refs: ReferenceItem[] = [
    {
      number: 1,
      name: 'factory-cutaway',
      status: 'briefed',
      addedAt: '2026-09-28',
      issueNumbers: [101, 102],
      imageFile: '01-factory-cutaway.png',
      briefFile: '01-factory-cutaway.md',
    },
  ];
  private readonly images = new Map<number, string>();

  list(): Promise<ReferenceList> {
    return Promise.resolve({ references: structuredClone(this.refs) });
  }

  add(request: AddReferenceRequest): Promise<AddReferenceOutcome> {
    const name = referenceName(request.filename);
    if (!name) return Promise.resolve({ ok: false, error: 'Images must be .png or .jpg' });
    const number = Math.max(0, ...this.refs.map((r) => r.number)) + 1;
    const nn = String(number).padStart(2, '0');
    const ext = /\.png$/i.test(request.filename) ? 'png' : 'jpg';
    this.refs.push({
      number,
      name,
      status: 'new',
      addedAt: new Date().toISOString().slice(0, 10),
      issueNumbers: [],
      imageFile: `${nn}-${name}.${ext}`,
      briefFile: `${nn}-${name}.md`,
    });
    this.images.set(number, `data:image/${ext === 'png' ? 'png' : 'jpeg'};base64,${request.data}`);
    return Promise.resolve({
      ok: true,
      number,
      name,
      prNumber: 0,
      issueNumber: 0,
      message: `Added reference ${nn} (fixture mode: no PR opened)`,
    });
  }

  imageUrl(ref: ReferenceItem): string {
    return this.images.get(ref.number) ?? 'data:,';
  }
}

/** "My Photo.PNG" → "my-photo"; null when the file is not a png or jpg. */
export function referenceName(filename: string): string | null {
  const m = /^(.*)\.(png|jpe?g)$/i.exec(filename.split(/[\\/]/).pop() ?? '');
  if (!m) return null;
  const name = m[1]!
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return name || 'reference';
}

/** Link for an issue a reference produced, or null when the repo is unknown. */
export function issueUrl(list: ReferenceList, issue: number): string | null {
  return list.repoUrl ? `${list.repoUrl.replace(/\/+$/, '')}/issues/${issue}` : null;
}
