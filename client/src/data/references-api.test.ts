import { describe, expect, it } from 'vitest';
import {
  FixtureReferencesApi,
  ServerReferencesApi,
  issueUrl,
  referenceName,
} from './references-api';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('references api', () => {
  it('names a reference from its file name', () => {
    expect(referenceName('My Photo.PNG')).toBe('my-photo');
    expect(referenceName('C:/pics/cut away.jpeg')).toBe('cut-away');
    expect(referenceName('notes.txt')).toBeNull();
  });

  it('links issues only when the repo is known', () => {
    expect(issueUrl({ references: [], repoUrl: 'https://github.com/o/r/' }, 7)).toBe(
      'https://github.com/o/r/issues/7',
    );
    expect(issueUrl({ references: [] }, 7)).toBeNull();
  });

  it('posts the image to the server and passes its refusal through', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const api = new ServerReferencesApi({
      baseUrl: 'http://127.0.0.1:8790/',
      fetch: (input, init) => {
        calls.push([String(input), init]);
        return Promise.resolve(json(400, { ok: false, error: 'Images must be .png or .jpg' }));
      },
    });
    const result = await api.add({ filename: 'a.gif', data: 'AA==', note: 'n' });
    expect(result).toEqual({ ok: false, error: 'Images must be .png or .jpg' });
    expect(calls[0]![0]).toBe('http://127.0.0.1:8790/api/references');
    expect(calls[0]![1]?.method).toBe('POST');
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
      filename: 'a.gif',
      data: 'AA==',
      note: 'n',
    });
  });

  it('serves image urls from the server', () => {
    const api = new ServerReferencesApi({ baseUrl: 'http://127.0.0.1:8790' });
    const url = api.imageUrl({
      number: 1,
      name: 'x',
      status: 'new',
      addedAt: '2026-10-05',
      issueNumbers: [],
      imageFile: '01-x.png',
      briefFile: '01-x.md',
    });
    expect(url).toBe('http://127.0.0.1:8790/api/references/01-x.png');
  });

  it('fixture mode adds new references to the board', async () => {
    const api = new FixtureReferencesApi();
    const before = (await api.list()).references.length;
    const result = await api.add({ filename: 'Mood board.png', data: 'AA==' });
    expect(result.ok).toBe(true);
    const refs = (await api.list()).references;
    expect(refs).toHaveLength(before + 1);
    expect(refs[refs.length - 1]).toMatchObject({
      name: 'mood-board',
      status: 'new',
      imageFile: '02-mood-board.png',
    });
    expect(api.imageUrl(refs[refs.length - 1]!)).toBe('data:image/png;base64,AA==');
    expect((await api.add({ filename: 'x.gif', data: '' })).ok).toBe(false);
  });
});
