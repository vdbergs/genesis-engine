/**
 * The CEO follow-up for a new reference.
 *
 * Adding a reference files this issue next to the reference PR. The run loop picks it up like
 * any other issue (the CEO role is Opus, which reads images), so the brief, the style guide and
 * asset list updates and the asset issues happen without the owner asking for them.
 */

import type { CreateIssueOptions } from '../github/types.js';

export interface ReferenceFollowUpInput {
  number: number;
  name: string;
  /** Image file name inside docs/visual/references. */
  imageFile: string;
  /** Brief file name inside docs/visual/references. */
  briefFile: string;
  /** The owner's note, if any. */
  note?: string;
  prNumber: number;
  /** Branch the reference PR is on. */
  branch: string;
}

/** Labels on the follow-up issue: `genesis` so the loop picks it up, `visual` for the area. */
export const REFERENCE_ISSUE_LABELS = ['genesis', 'visual'];

/** Two-digit reference number, e.g. 2 → "02". */
export function padReferenceNumber(number: number): string {
  return String(number).padStart(2, '0');
}

/** Build the follow-up issue for a freshly added reference. */
export function buildReferenceFollowUp(input: ReferenceFollowUpInput): CreateIssueOptions {
  const nn = padReferenceNumber(input.number);
  const dir = 'docs/visual/references';
  const lines = [
    `The owner added reference ${nn} (\`${input.name}\`) in PR #${input.prNumber}.`,
    '',
    `- Image: \`${dir}/${input.imageFile}\``,
    `- Brief stub: \`${dir}/${input.briefFile}\``,
    ...(input.note ? ['', `**Owner's note:** ${input.note}`] : []),
    '',
    `Until #${input.prNumber} merges the files are only on branch \`${input.branch}\`: run`,
    `\`git fetch origin ${input.branch} && git checkout origin/${input.branch} -- ${dir}\``,
    'to get them, and keep them in your PR.',
    '',
    '## What to do',
    '',
    `1. **Read the image** and replace the stub in \`${input.briefFile}\` with a real brief: what it shows, take from it, don't take from it, a mapping table (picture → Genesis), open questions. Remove the \`<!-- brief-stub -->\` line, set \`**Status:** briefed\`.`,
    '2. **Update `docs/visual/style-guide.md` and `docs/visual/asset-list.md`** where the reference changes or adds to them. Add a row for it to `docs/visual/references/README.md`.',
    `3. **File or adjust the asset issues** the reference needs (labels \`genesis\`, \`visual\`). Each links reference ${nn}. List them on the brief's \`**Issues:** #n, #m\` line.`,
    '4. Once the asset issues are merged, set the brief to `**Status:** applied`.',
  ];
  return {
    title: `Reference ${nn}: brief, style guide and asset issues for ${input.name}`,
    body: lines.join('\n'),
    labels: REFERENCE_ISSUE_LABELS,
  };
}
