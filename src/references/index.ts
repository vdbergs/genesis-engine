/** Reference board: adding owner images to docs/visual/references, directly or through a PR. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { GitHubClient } from '../github/types.js';
import type { GitRunner } from '../git/worktrees.js';
import { buildReferenceFollowUp, padReferenceNumber } from './followup.js';
import { BRIEF_STUB_MARKER, highestNumber, ReferenceStore } from './store.js';
import type { AddReferenceResult } from './types.js';

/** Largest image accepted. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Longest owner note kept. */
export const MAX_NOTE_LENGTH = 2000;

/** Where references live, relative to the repo root. */
export const REFERENCES_REPO_PATH = 'docs/visual/references';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/** Check that `data` is a PNG or JPEG of acceptable size under a matching extension; return the extension to save as. */
export function validateImage(filename: string, data: Buffer): '.png' | '.jpg' | '.jpeg' {
  const ext = extname(filename).toLowerCase();
  if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
    throw new Error(`Unsupported image type "${ext || filename}": use a .png, .jpg or .jpeg file`);
  }
  if (data.length === 0) throw new Error('Image is empty');
  if (data.length > MAX_IMAGE_BYTES) {
    throw new Error(`Image is too large (${data.length} bytes; the limit is ${MAX_IMAGE_BYTES})`);
  }
  const magic = ext === '.png' ? PNG_MAGIC : JPEG_MAGIC;
  if (!data.subarray(0, magic.length).equals(magic)) {
    throw new Error(`File is not a valid ${ext === '.png' ? 'PNG' : 'JPEG'} image`);
  }
  return ext;
}

/** A kebab-case name from an image filename. */
export function referenceName(filename: string): string {
  const name = basename(filename)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!name) throw new Error('Could not make a reference name from the image filename');
  return name;
}

/** Collapse an owner's note to something safe to put in a brief: trimmed, bounded, no HTML comment markers. */
export function cleanNote(note: string | undefined): string | undefined {
  const text = note?.replace(/<!--|-->/g, '').trim().slice(0, MAX_NOTE_LENGTH);
  return text ? text : undefined;
}

/** The brief stub for a new reference. The CEO replaces it; see the README in the references folder. */
export function createBriefStub(input: {
  number: string;
  name: string;
  imageFile: string;
  addedOn: string;
  note?: string;
}): string {
  return `# Reference ${input.number}: ${input.name}

![${input.name}](${input.imageFile})

**Status:** new
**Added:** ${input.addedOn}
**Issues:** none yet
**Owner's direction:** ${input.note ?? '(no note given)'}

${BRIEF_STUB_MARKER}
_Stub. The CEO reads the image and replaces everything below with the real brief, then removes the stub line above._

## What it shows

## Take from it

## Don't take from it

## How it maps to the factory

| In the picture | In Genesis | Driven by |
| --- | --- | --- |

## Open questions
`;
}

/** Input to add: the bytes and the file name they came from. */
export interface ReferenceImage {
  filename: string;
  data: Buffer;
}

/** Read an image from disk (size-checked before it is read). */
export function readImageFile(imagePath: string): ReferenceImage {
  if (!existsSync(imagePath) || !statSync(imagePath).isFile()) {
    throw new Error(`Image file not found: ${imagePath}`);
  }
  if (statSync(imagePath).size > MAX_IMAGE_BYTES) {
    throw new Error(`Image is too large (the limit is ${MAX_IMAGE_BYTES} bytes)`);
  }
  return { filename: basename(imagePath), data: readFileSync(imagePath) };
}

/**
 * Add a reference to a references folder: `NN-name.<ext>` plus a brief stub that carries the note.
 * The number is claimed with an exclusive lock file and the files are written exclusively, so
 * concurrent adds never take the same number and nothing is overwritten. `claimedNumbers` are
 * numbers taken elsewhere (unmerged reference branches); the new number is above all of them.
 */
export function addReferenceFiles(
  image: ReferenceImage,
  options: { note?: string; referencesDir: string; claimedNumbers?: Iterable<number> },
): AddReferenceResult {
  const ext = validateImage(image.filename, image.data);
  const name = referenceName(image.filename);
  const note = cleanNote(options.note);
  mkdirSync(options.referencesDir, { recursive: true });
  const claimed = [...(options.claimedNumbers ?? [])];
  const highest = (): number => Math.max(highestNumber(options.referencesDir), ...claimed);

  // `skip` steps past numbers whose lock is held (a concurrent add, or a stale lock from a crash).
  let skip = 0;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const number = padReferenceNumber(highest() + 1 + skip);
    const lock = join(options.referencesDir, `.claim-${number}`);
    try {
      writeFileSync(lock, '', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        skip += 1;
        continue;
      }
      throw error;
    }
    try {
      // Re-check under the lock: another add may have finished between the scan and the claim.
      if (highest() >= Number(number)) continue;
      const imageFile = `${number}-${name}${ext}`;
      const briefFile = `${number}-${name}.md`;
      writeFileSync(join(options.referencesDir, imageFile), image.data, { flag: 'wx' });
      writeFileSync(
        join(options.referencesDir, briefFile),
        createBriefStub({
          number,
          name,
          imageFile,
          addedOn: new Date().toISOString().slice(0, 10),
          note,
        }),
        { flag: 'wx' },
      );
      return {
        number: Number(number),
        name,
        imagePath: imageFile,
        briefPath: briefFile,
        message: `Reference ${number}: ${name} added (${imageFile}, ${briefFile}).`,
      };
    } finally {
      unlinkSync(lock);
    }
  }
  throw new Error('Could not claim a reference number; try again');
}

/** Add a reference from an image file straight into a references folder (no PR). */
export async function addReference(
  imagePath: string,
  options: { note?: string; referencesDir: string },
): Promise<AddReferenceResult> {
  return addReferenceFiles(readImageFile(imagePath), options);
}

/** Result of adding a reference through a PR. */
export interface AddReferencePrResult extends AddReferenceResult {
  prNumber: number;
  /** The CEO follow-up issue filed next to the PR. */
  issueNumber: number;
  branch: string;
}

/** Run git and throw with its message when it fails. */
async function git(runner: GitRunner, cwd: string, args: string[]): Promise<string> {
  const result = await runner(args, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`}`);
  }
  return result.stdout;
}

/** Branches that add references are named `genesis/reference-NN-name`; NN is the number they claim. */
const REFERENCE_BRANCH_PREFIX = 'genesis/reference-';

/** Reference branches on the remote and the numbers they claim, so unmerged adds are not reused. */
async function remoteReferenceBranches(
  run: (cwd: string, args: string[]) => Promise<string>,
  repoRoot: string,
  remote: string,
): Promise<{ number: number; branch: string }[]> {
  const out = await run(repoRoot, ['ls-remote', '--heads', remote, `${REFERENCE_BRANCH_PREFIX}*`]);
  const branches: { number: number; branch: string }[] = [];
  for (const line of out.split('\n')) {
    const branch = line.split('\t')[1]?.trim().replace(/^refs\/heads\//, '');
    const match = branch?.match(/^genesis\/reference-(\d+)-/);
    if (branch && match) branches.push({ number: Number(match[1]), branch });
  }
  return branches;
}

/** Adds through a PR run one at a time in this process, so concurrent requests don't race for a number. */
let prQueue: Promise<unknown> = Promise.resolve();

/** How often a number is re-picked after another process claimed it at the same time. */
const MAX_NUMBER_ATTEMPTS = 5;

/** How often filing the CEO follow-up issue is tried once the PR is open. */
const ISSUE_ATTEMPTS = 3;

/**
 * Add a reference through a pull request, then file the CEO follow-up issue.
 *
 * The work happens in a throwaway worktree cut from `<remote>/<baseBranch>`, so the caller's
 * checkout, branch and uncommitted work are never touched. A failed fetch, commit or push aborts
 * before any PR is opened; the worktree and local branch are always removed.
 *
 * The number is above both the references on the base branch and those claimed by open
 * `genesis/reference-*` branches. If another process pushes a branch with the same number at the
 * same time, the one whose branch name sorts later deletes its branch and picks the next number.
 */
export function addReferenceWithPR(
  image: ReferenceImage,
  options: {
    note?: string;
    repoRoot: string;
    github: GitHubClient;
    gitRunner: GitRunner;
    baseBranch?: string;
    remote?: string;
  },
): Promise<AddReferencePrResult> {
  const result = prQueue.then(() => addReferenceWithPRNow(image, options));
  prQueue = result.catch(() => undefined);
  return result;
}

async function addReferenceWithPRNow(
  image: ReferenceImage,
  options: Parameters<typeof addReferenceWithPR>[1],
): Promise<AddReferencePrResult> {
  validateImage(image.filename, image.data); // fail before touching git
  const baseBranch = options.baseBranch ?? 'main';
  const remote = options.remote ?? 'origin';
  const run = (cwd: string, args: string[]): Promise<string> => git(options.gitRunner, cwd, args);

  await run(options.repoRoot, ['fetch', remote, baseBranch]);

  let pushed: { added: AddReferenceResult; branch: string } | undefined;
  for (let attempt = 0; attempt < MAX_NUMBER_ATTEMPTS && !pushed; attempt += 1) {
    pushed = await pushReferenceBranch(image, options, run, baseBranch, remote);
  }
  if (!pushed) throw new Error('Could not claim a reference number on the remote; try again');
  const { added, branch } = pushed;
  const nn = padReferenceNumber(added.number);
  const title = `Reference ${nn}: ${added.name}`;

  const note = cleanNote(options.note);
  const pr = await options.github.openPullRequest({
    title,
    head: branch,
    base: baseBranch,
    body: [
      `Adds reference ${nn} to the reference board.`,
      '',
      `- Image: \`${REFERENCES_REPO_PATH}/${added.imagePath}\``,
      `- Brief stub: \`${REFERENCES_REPO_PATH}/${added.briefPath}\``,
      ...(note ? ['', `**Owner's note:** ${note}`] : []),
      '',
      'The CEO follow-up (brief, style guide, asset list, asset issues) is filed as its own issue.',
    ].join('\n'),
  });

  // The PR is already open: retry the issue rather than leave the reference without a CEO follow-up,
  // and if it still fails, name the PR so the owner doesn't re-add the reference.
  let issue: Awaited<ReturnType<GitHubClient['createIssue']>> | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt < ISSUE_ATTEMPTS && !issue; attempt += 1) {
    try {
      issue = await options.github.createIssue(
        buildReferenceFollowUp({
          number: added.number,
          name: added.name,
          imageFile: added.imagePath,
          briefFile: added.briefPath,
          note,
          prNumber: pr.number,
          branch,
        }),
      );
    } catch (error) {
      lastError = error;
    }
  }
  if (!issue) {
    const reason = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(
      `Reference ${nn}: ${added.name} was opened as PR #${pr.number}, but filing the CEO follow-up issue failed (${reason}). ` +
        `Do not add the reference again; file the follow-up for PR #${pr.number} by hand.`,
    );
  }
  return {
    ...added,
    prNumber: pr.number,
    issueNumber: issue.number,
    branch,
    message: `Reference ${nn}: ${added.name} → PR #${pr.number}, follow-up issue #${issue.number} (branch ${branch}).`,
  };
}

/**
 * Commit the reference on a new branch in a throwaway worktree and push it. Returns undefined
 * (after deleting the pushed branch) when another branch claimed the same number meanwhile.
 */
async function pushReferenceBranch(
  image: ReferenceImage,
  options: Parameters<typeof addReferenceWithPR>[1],
  run: (cwd: string, args: string[]) => Promise<string>,
  baseBranch: string,
  remote: string,
): Promise<{ added: AddReferenceResult; branch: string } | undefined> {
  const claimed = await remoteReferenceBranches(run, options.repoRoot, remote);
  const workDir = mkdtempSync(join(tmpdir(), 'genesis-ref-'));
  let branch: string | undefined;
  try {
    await run(options.repoRoot, ['worktree', 'add', '--detach', workDir, `${remote}/${baseBranch}`]);

    const added = addReferenceFiles(image, {
      note: options.note,
      referencesDir: join(workDir, ...REFERENCES_REPO_PATH.split('/')),
      claimedNumbers: claimed.map((c) => c.number),
    });
    const nn = padReferenceNumber(added.number);
    branch = `${REFERENCE_BRANCH_PREFIX}${nn}-${added.name}`;

    await run(workDir, ['checkout', '-b', branch]);
    await run(workDir, ['add', '--', REFERENCES_REPO_PATH]);
    await run(workDir, ['commit', '-m', `Reference ${nn}: ${added.name}\n\nAdds the reference image and a brief stub.`]);
    await run(workDir, ['push', '-u', remote, branch]);

    const ours = branch;
    const rivals = (await remoteReferenceBranches(run, options.repoRoot, remote)).filter(
      (c) => c.number === added.number && c.branch !== ours,
    );
    if (rivals.some((c) => c.branch < ours)) {
      await run(options.repoRoot, ['push', remote, '--delete', ours]);
      return undefined;
    }
    return { added, branch };
  } finally {
    await options.gitRunner(['worktree', 'remove', '--force', workDir], { cwd: options.repoRoot }).catch(() => undefined);
    rmSync(workDir, { recursive: true, force: true });
    if (branch) {
      await options.gitRunner(['branch', '-D', branch], { cwd: options.repoRoot }).catch(() => undefined);
    }
  }
}

export { ReferenceStore };
export type { Reference, ReferenceStatus, AddReferenceResult } from './types.js';
