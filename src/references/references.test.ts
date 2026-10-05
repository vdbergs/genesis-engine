import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import { spawnGitRunner } from '../git/worktrees.js';
import {
  addReference,
  addReferenceFiles,
  addReferenceWithPR,
  cleanNote,
  MAX_IMAGE_BYTES,
  readImageFile,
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

describe('addReferenceWithPR (real git)', () => {
  const env = {
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  let origin: string;
  let repo: string;

  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };

  beforeEach(() => {
    Object.assign(process.env, env);
    origin = join(dir, 'origin.git');
    repo = join(dir, 'repo');
    git(dir, 'init', '--bare', '-b', 'main', origin);
    git(dir, 'clone', origin, repo);
    git(repo, 'checkout', '-b', 'main');
    mkdirSync(join(repo, 'docs', 'visual', 'references'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'visual', 'references', '01-first.png'), PNG);
    writeFileSync(join(repo, 'docs', 'visual', 'references', '01-first.md'), '# First\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'push', '-u', 'origin', 'main');
  });

  it('pushes a branch with the image and brief, opens a PR and the CEO issue, and leaves the checkout alone', async () => {
    git(repo, 'checkout', '-b', 'my-work');
    writeFileSync(join(repo, 'wip.txt'), 'work in progress');
    const github = new FakeGitHub();

    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      { note: 'warm windows', repoRoot: repo, github, gitRunner: spawnGitRunner },
    );

    expect(result.number).toBe(2);
    expect(result.branch).toBe('genesis/reference-02-dusk');
    const files = git(origin, 'ls-tree', '-r', '--name-only', result.branch).split('\n');
    expect(files).toContain('docs/visual/references/02-dusk.png');
    expect(files).toContain('docs/visual/references/02-dusk.md');
    expect(git(origin, 'show', `${result.branch}:docs/visual/references/02-dusk.md`)).toContain('warm windows');

    const issues = await github.listOpenIssues(['genesis']);
    expect(issues).toHaveLength(1);
    expect(issues[0].number).toBe(result.issueNumber);
    expect(issues[0].body).toContain(`#${result.prNumber}`);

    // The caller's checkout is untouched: same branch, work in progress intact, no leftovers.
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('my-work');
    expect(readFileSync(join(repo, 'wip.txt'), 'utf8')).toBe('work in progress');
    expect(existsSync(join(repo, 'docs', 'visual', 'references', '02-dusk.png'))).toBe(false);
    expect(git(repo, 'branch', '--list', result.branch).trim()).toBe('');
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });

  it('skips numbers claimed by unmerged reference branches on the remote', async () => {
    git(repo, 'push', 'origin', 'main:genesis/reference-02-pending');
    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      { repoRoot: repo, github: new FakeGitHub(), gitRunner: spawnGitRunner },
    );
    expect(result.number).toBe(3);
    expect(result.branch).toBe('genesis/reference-03-dusk');
  });

  it('gives concurrent adds in one process different numbers', async () => {
    const github = new FakeGitHub();
    const add = (filename: string) =>
      addReferenceWithPR({ filename, data: PNG }, { repoRoot: repo, github, gitRunner: spawnGitRunner });
    const results = await Promise.all([add('a.png'), add('b.png')]);
    expect(results.map((r) => r.number).sort()).toEqual([2, 3]);
  });

  it('yields and picks the next number when another process pushed the same number at the same time', async () => {
    const github = new FakeGitHub();
    let raced = false;
    const result = await addReferenceWithPR(
      { filename: 'Dusk.png', data: PNG },
      {
        repoRoot: repo,
        github,
        gitRunner: async (args, opts) => {
          const r = await spawnGitRunner(args, opts);
          if (args[0] === 'push' && args.includes('-u') && !raced) {
            raced = true;
            git(repo, 'push', 'origin', 'main:genesis/reference-02-aaa');
          }
          return r;
        },
      },
    );
    expect(result.number).toBe(3);
    const heads = git(origin, 'branch', '--list', 'genesis/*');
    expect(heads).toContain('genesis/reference-02-aaa');
    expect(heads).toContain('genesis/reference-03-dusk');
    expect(heads).not.toContain('genesis/reference-02-dusk');
  });

  it('retries the follow-up issue and names the open PR when it keeps failing', async () => {
    let calls = 0;
    const flaky = new FakeGitHub();
    const createIssue = flaky.createIssue.bind(flaky);
    flaky.createIssue = async (opts) => {
      calls += 1;
      if (calls < 2) throw new Error('rate limited');
      return createIssue(opts);
    };
    const ok = await addReferenceWithPR({ filename: 'a.png', data: PNG }, { repoRoot: repo, github: flaky, gitRunner: spawnGitRunner });
    expect(calls).toBe(2);
    expect(ok.issueNumber).toBeGreaterThan(0);

    const broken = new FakeGitHub();
    broken.createIssue = async () => {
      throw new Error('rate limited');
    };
    await expect(
      addReferenceWithPR({ filename: 'b.png', data: PNG }, { repoRoot: repo, github: broken, gitRunner: spawnGitRunner }),
    ).rejects.toThrow(/opened as PR #\d+.*rate limited.*Do not add the reference again/);
  });

  it('fails without opening a PR when the push fails', async () => {
    git(repo, 'remote', 'set-url', '--push', 'origin', join(dir, 'missing.git'));
    const github = new FakeGitHub();

    await expect(
      addReferenceWithPR({ filename: 'a.png', data: PNG }, { repoRoot: repo, github, gitRunner: spawnGitRunner }),
    ).rejects.toThrow(/git push failed/);

    expect(await github.listOpenIssues()).toEqual([]);
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(git(repo, 'branch', '--list', 'genesis/*').trim()).toBe('');
  });

  it('fails when the base branch cannot be fetched', async () => {
    await expect(
      addReferenceWithPR(
        { filename: 'a.png', data: PNG },
        { repoRoot: repo, github: new FakeGitHub(), gitRunner: spawnGitRunner, baseBranch: 'nope' },
      ),
    ).rejects.toThrow(/git fetch failed/);
  });

  it('rejects a bad image before any git work', async () => {
    const calls: unknown[] = [];
    await expect(
      addReferenceWithPR(
        { filename: 'a.png', data: Buffer.from('nope') },
        {
          repoRoot: repo,
          github: new FakeGitHub(),
          gitRunner: async (args) => {
            calls.push(args);
            return { stdout: '', stderr: '', exitCode: 0 };
          },
        },
      ),
    ).rejects.toThrow(/not a valid PNG/);
    expect(calls).toEqual([]);
  });

  it('reads an image from disk with a size check', () => {
    writeFileSync(join(dir, 'a.png'), PNG);
    expect(readImageFile(join(dir, 'a.png')).filename).toBe('a.png');
    expect(() => readImageFile(join(dir, 'missing.png'))).toThrow(/not found/);
  });
});
