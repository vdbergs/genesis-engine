/**
 * Handoff notes: persisted session state for context compacting and graceful stops.
 *
 * When a session pauses (usage limit, local model context full, or explicit stop),
 * a handoff note captures the work-in-progress so a fresh session can continue from
 * the exact same point. Format: goal, files changed, what works, what failed, next step.
 *
 * Stored in `.genesis/handoff.md` in the worktree; cleared when an issue is done.
 */

/** One handoff note with all fields required. */
export interface HandoffNote {
  /** Issue number this note belongs to. */
  issueNumber: number;
  /** Goal: what the current task is trying to achieve (one sentence). */
  goal: string;
  /** Files changed: list of paths modified in this session. */
  filesChanged: string[];
  /** What works: summary of completed work (1–3 sentences). */
  whatWorks: string;
  /** What failed: summary of known failures and their causes (can be empty). */
  whatFailed: string;
  /** Next step: the one thing to do next (one sentence). */
  nextStep: string;
}

/** Render a handoff note to markdown. */
export function formatHandoffNote(note: HandoffNote): string {
  const lines = [
    '# Handoff Note',
    '',
    `**Issue:** #${note.issueNumber}`,
    '',
    '## Goal',
    `${note.goal}`,
    '',
    '## Files Changed',
    note.filesChanged.length > 0
      ? note.filesChanged.map((f) => `- ${f}`).join('\n')
      : '(none)',
    '',
    '## What Works',
    `${note.whatWorks}`,
    '',
    '## What Failed',
    note.whatFailed || '(nothing so far)',
    '',
    '## Next Step',
    `${note.nextStep}`,
  ];
  return lines.join('\n');
}

/** Parse markdown handoff note back to structured form. */
export function parseHandoffNote(markdown: string, issueNumber: number): HandoffNote {
  const sections: Record<string, string> = {};
  let currentSection = '';
  let currentContent: string[] = [];

  const lines = markdown.split('\n');
  for (const line of lines) {
    if (line.match(/^## /)) {
      if (currentSection) {
        sections[currentSection] = currentContent.join('\n').trim();
      }
      currentSection = line.replace(/^## /, '').trim();
      currentContent = [];
    } else if (line.match(/^# /)) {
      // Skip main header
      continue;
    } else if (currentSection) {
      currentContent.push(line);
    }
  }
  if (currentSection) {
    sections[currentSection] = currentContent.join('\n').trim();
  }

  const filesText = sections['Files Changed'] || '';
  const filesChanged = filesText
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim());

  return {
    issueNumber,
    goal: sections['Goal'] || '',
    filesChanged,
    whatWorks: sections['What Works'] || '',
    whatFailed: sections['What Failed'] || '',
    nextStep: sections['Next Step'] || '',
  };
}
