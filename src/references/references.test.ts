import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addReference,
  addReferenceFiles,
  cleanNote,
  MAX_IMAGE_BYTES,
  referenceName,
  validateImage,
} from './index.js';
import { buildReferenceFollowUp } from './followup.js';
import { BRIEF_STUB_MARKER, briefIssues, briefStatus, ReferenceStore } from './store.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('data')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('data')]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ref-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('validateImage', () => {
  it('accepts png and jpeg and keeps the extension', () => {
    expect(validateImage('a.PNG', PNG)).toBe('.png');
    expect(validateImage('a.jpg', JPG)).toBe('.jpg');
    expect(validateImage('a.jpeg', JPG)).toBe('.jpeg');
  });

  it('rejects unsupported extensions, wrong content, empty and oversized files', () => {
    expect(() => validateImage('a.gif', PNG)).toThrow(/Unsupported/);
    expect(() => validateImage('a', PNG)).toThrow(/Unsupported/);
    expect(() => validateImage('a.png', Buffer.from('not an image'))).toThrow(/not a valid PNG/);
    expect(() => validateImage('a.jpg', PNG)).toThrow(/not a valid JPEG/);
    expect(() => validateImage('a.png', Buffer.alloc(0))).toThrow(/empty/);
    expect(() => validateImage('a.png', Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]))).toThrow(/too large/);
  });
});

describe('names and notes', () => {
  it('makes kebab-case names', () => {
    expect(referenceName('My Image (1).png')).toBe('my-image-1');
    expect(() => referenceName('###.png')).toThrow();
  });

  it('trims notes and strips comment markers', () => {
    expect(cleanNote('  moody <!-- x --> ')).toBe('moody  x');
    expect(cleanNote('   ')).toBeUndefined();
  });
});

describe('addReference', () => {
  it('saves the image and a brief stub that carries the note and links the image', async () => {
    const img = join(dir, 'My Image.png');
    writeFileSync(img, PNG);
    const refs = join(dir, 'refs');
    const result = await addReference(img, { note: 'moody dusk', referencesDir: refs });

    expect(result.imagePath).toBe('01-my-image.png');
    expect(readdirSync(refs).sort()).toEqual(['01-my-image.md', '01-my-image.png']);
    const brief = readFileSync(join(refs, '01-my-image.md'), 'utf8');
    expect(brief).toContain('![my-image](01-my-image.png)');
    expect(brief).toContain("**Owner's direction:** moody dusk");
    expect(brief).toContain(BRIEF_STUB_MARKER);
    expect(brief).toContain('## Take from it');
    expect(briefStatus(brief)).toBe('new');
  });

  it('links a .jpg image with its real extension', async () => {
    const img = join(dir, 'photo.jpg');
    writeFileSync(img, JPG);
    const refs = join(dir, 'refs');
    await addReference(img, { referencesDir: refs });
    expect(readFileSync(join(refs, '01-photo.md'), 'utf8')).toContain('(01-photo.jpg)');
  });

  it('rejects a missing file, a non-image and a bad extension without writing anything', async () => {
    const refs = join(dir, 'refs');
    await expect(addReference(join(dir, 'nope.png'), { referencesDir: refs })).rejects.toThrow(/not found/);
    writeFileSync(join(dir, 'x.png'), 'text');
    await expect(addReference(join(dir, 'x.png'), { referencesDir: refs })).rejects.toThrow(/not a valid PNG/);
    writeFileSync(join(dir, 'x.bmp'), PNG);
    await expect(addReference(join(dir, 'x.bmp'), { referencesDir: refs })).rejects.toThrow(/Unsupported/);
    expect(existsSync(refs) ? readdirSync(refs) : []).toEqual([]);
  });

  it('numbers past 99 and never overwrites', () => {
    const refs = join(dir, 'refs');
    mkdirSync(refs);
    writeFileSync(join(refs, '99-old.png'), PNG);
    const a = addReferenceFiles({ filename: 'a.png', data: PNG }, { referencesDir: refs });
    expect(a.imagePath).toBe('100-a.png');
    const b = addReferenceFiles({ filename: 'a.png', data: PNG }, { referencesDir: refs });
    expect(b.imagePath).toBe('101-a.png');
    expect(readdirSync(refs).filter((f) => f.startsWith('.claim'))).toEqual([]);
  });

  it('skips a number whose claim is held (a concurrent or crashed add)', () => {
    const refs = join(dir, 'refs');
    mkdirSync(refs);
    writeFileSync(join(refs, '.claim-01'), '');
    const result = addReferenceFiles({ filename: 'a.png', data: PNG }, { referencesDir: refs });
    expect(result.number).toBe(2);
  });
});

describe('ReferenceStore', () => {
  it('reads status, issues and dates from the files', () => {
    const refs = join(dir, 'refs');
    addReferenceFiles({ filename: 'one.png', data: PNG }, { referencesDir: refs });
    writeFileSync(join(refs, '02-two.png'), PNG);
    writeFileSync(
      join(refs, '02-two.md'),
      '# Two\n\n**Status:** briefed\n**Added:** 2026-10-01\n**Issues:** #12, #13, #12\n\n## Take from it\nstyle-guide applied here\n',
    );
    writeFileSync(join(refs, '03-three.png'), PNG);
    writeFileSync(join(refs, '03-three.md'), '# Three\n\n**Status:** applied\n**Issues:** #20\n');
    writeFileSync(join(refs, '04-bare.png'), PNG);

    const list = new ReferenceStore({ referencesDir: refs }).listReferences();
    expect(list.map((r) => [r.number, r.status])).toEqual([
      [1, 'new'],
      [2, 'briefed'],
      [3, 'applied'],
      [4, 'new'],
    ]);
    expect(list[1].issueNumbers).toEqual([12, 13]);
    expect(list[1].addedAt).toBe('2026-10-01');
    expect(list[0].issueNumbers).toEqual([]);
    // Stable across calls (no regenerated timestamps).
    expect(new ReferenceStore({ referencesDir: refs }).listReferences()).toEqual(list);
  });

  it('lists references numbered 100 and up, and an empty folder', () => {
    const refs = join(dir, 'refs');
    expect(new ReferenceStore({ referencesDir: refs }).listReferences()).toEqual([]);
    mkdirSync(refs);
    writeFileSync(join(refs, '100-big.png'), PNG);
    const store = new ReferenceStore({ referencesDir: refs });
    expect(store.getReference(100)?.name).toBe('big');
    expect(store.getNextNumber()).toBe('101');
  });

  it('treats a brief with the stub removed as briefed, and parses issue lines', () => {
    expect(briefStatus('# x\n\nreal content')).toBe('briefed');
    expect(briefIssues('**Issues:** none yet')).toEqual([]);
  });
});

describe('buildReferenceFollowUp', () => {
  it('asks for the brief, style guide, asset list and linked issues', () => {
    const issue = buildReferenceFollowUp({
      number: 3,
      name: 'dusk',
      imageFile: '03-dusk.png',
      briefFile: '03-dusk.md',
      note: 'warm windows',
      prNumber: 7,
      branch: 'genesis/reference-03-dusk',
    });
    expect(issue.title).toContain('Reference 03');
    expect(issue.labels).toContain('genesis');
    for (const text of ['#7', '03-dusk.png', 'warm windows', 'style-guide.md', 'asset-list.md', '**Issues:**', 'genesis/reference-03-dusk']) {
      expect(issue.body).toContain(text);
    }
  });
});
