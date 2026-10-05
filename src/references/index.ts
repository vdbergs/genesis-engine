/** Reference board: managing reference images and briefs. */

import { copyFileSync, writeFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import type { AddReferenceResult } from './types.js';
import { ReferenceStore } from './store.js';
import type { GitHubClient } from '../github/types.js';
import type { GitRunner } from '../git/worktrees.js';

/** Creates a reference brief stub. */
function createBriefStub(number: string, name: string): string {
  return `# Reference ${number}: ${name}

![Reference image](${number}-${name}${extname(name)})

**Owner's direction:** [Brief description of what this reference shows and why it matters.]

## What it shows

[Describe the key visual elements and composition.]

## Take from it

[List the design decisions and patterns to adopt.]

## Don't take from it

[List what should NOT be copied from this reference.]

## Open questions

1. [Question for the CEO/designers]
`;
}

/** Adds a new reference from an image file. */
export async function addReference(
  imagePath: string,
  options: {
    note?: string;
    referencesDir: string;
    stateDir: string;
  },
): Promise<AddReferenceResult> {
  if (!existsSync(imagePath)) {
    throw new Error(`Image file not found: ${imagePath}`);
  }

  if (!existsSync(options.referencesDir)) {
    mkdirSync(options.referencesDir, { recursive: true });
  }

  const store = new ReferenceStore({
    referencesDir: options.referencesDir,
    stateDir: options.stateDir,
  });

  const refNumber = store.getNextNumber();

  // Extract name from filename (remove extension, clean up)
  let refName = basename(imagePath);
  refName = refName.replace(/\.[^.]+$/, ''); // Remove extension
  refName = refName.replace(/[^a-z0-9-]/gi, '-').toLowerCase(); // Normalize to kebab-case
  refName = refName.replace(/-+/g, '-').replace(/^-|-$/g, ''); // Clean up extra dashes

  if (!refName) {
    throw new Error('Could not generate valid reference name from image filename');
  }

  // Determine target extension
  const srcExt = extname(imagePath).toLowerCase();
  const validExts = ['.png', '.jpg', '.jpeg'];
  const targetExt = validExts.includes(srcExt) ? srcExt : '.png';

  // Build target paths
  const targetImageName = `${refNumber}-${refName}${targetExt}`;
  const targetImagePath = join(options.referencesDir, targetImageName);
  const targetBriefName = `${refNumber}-${refName}.md`;
  const targetBriefPath = join(options.referencesDir, targetBriefName);

  // Copy image
  copyFileSync(imagePath, targetImagePath);

  // Create brief stub
  const briefContent = createBriefStub(refNumber, refName);
  writeFileSync(targetBriefPath, briefContent);

  // Save metadata
  store.saveReference({
    number: parseInt(refNumber, 10),
    name: refName,
    status: 'new',
    addedAt: new Date().toISOString(),
    issueNumbers: [],
    briefComplete: false,
    stylesUpdated: false,
  });

  return {
    number: parseInt(refNumber, 10),
    name: refName,
    imagePath: targetImageName,
    briefPath: targetBriefName,
    message: `Reference ${refNumber}: ${refName} added. Created ${targetImageName} and ${targetBriefName}.${
      options.note ? ` Note: ${options.note}` : ''
    }`,
  };
}

/** Adds a reference and creates a PR for it. */
export async function addReferenceWithPR(
  imagePath: string,
  options: {
    note?: string;
    referencesDir: string;
    stateDir: string;
    repoRoot: string;
    github: GitHubClient;
    gitRunner: GitRunner;
    baseBranch?: string;
  },
): Promise<{ prNumber: number; message: string }> {
  const baseBranch = options.baseBranch ?? 'main';

  // First, add the reference files
  const addResult = await addReference(imagePath, {
    note: options.note,
    referencesDir: options.referencesDir,
    stateDir: options.stateDir,
  });

  // Create a branch for the reference PR
  const branchName = `genesis/reference-${String(addResult.number).padStart(2, '0')}`;

  // Ensure we're on the base branch and create the new branch
  await options.gitRunner(['checkout', baseBranch], { cwd: options.repoRoot });
  await options.gitRunner(['pull', 'origin', baseBranch], { cwd: options.repoRoot }).catch(() => {
    // Pull may fail if origin doesn't exist; that's OK for local testing
  });
  await options.gitRunner(['checkout', '-b', branchName], { cwd: options.repoRoot });

  // Copy files to the working directory
  const sourceImagePath = join(options.referencesDir, addResult.imagePath);
  const targetImagePath = join(options.repoRoot, 'docs', 'visual', 'references', addResult.imagePath);
  const sourceBriefPath = join(options.referencesDir, addResult.briefPath);
  const targetBriefPath = join(options.repoRoot, 'docs', 'visual', 'references', addResult.briefPath);

  mkdirSync(join(options.repoRoot, 'docs', 'visual', 'references'), { recursive: true });

  // Read the files we just created
  const imageContent = readFileSync(sourceImagePath);
  const briefContent = readFileSync(sourceBriefPath, 'utf8');

  writeFileSync(targetImagePath, imageContent);
  writeFileSync(targetBriefPath, briefContent);

  // Stage and commit
  await options.gitRunner(['add', 'docs/visual/references/'], { cwd: options.repoRoot });
  await options.gitRunner(
    [
      'commit',
      '-m',
      `Reference ${String(addResult.number).padStart(2, '0')}: ${addResult.name}

Added reference image and brief stub to the reference board.
${options.note ? `\nNote: ${options.note}` : ''}`,
    ],
    { cwd: options.repoRoot },
  );

  // Push the branch
  await options.gitRunner(['push', '-u', 'origin', branchName], { cwd: options.repoRoot }).catch(() => {
    // Push may fail if origin doesn't exist; that's OK for local testing
  });

  // Create the PR
  const pr = await options.github.openPullRequest({
    title: `Reference ${String(addResult.number).padStart(2, '0')}: ${addResult.name}`,
    head: branchName,
    base: baseBranch,
    body: `## New Reference: ${addResult.name}

![Reference image](docs/visual/references/${addResult.imagePath})

${options.note ? `**Note:** ${options.note}\n\n` : ''}## CEO Follow-up Required

This reference needs:
1. A completed brief explaining the design decisions
2. Updates to \`style-guide.md\` with any new patterns
3. Updates to \`asset-list.md\` with new assets
4. New issues filed for any asset work required

See the brief stub at \`docs/visual/references/${addResult.briefPath}\` for the template.`,
  });

  return {
    prNumber: pr.number,
    message: `Reference PR #${pr.number} created on branch ${branchName}`,
  };
}

export { ReferenceStore };
export type { Reference, ReferenceStatus, AddReferenceResult } from './types.js';
