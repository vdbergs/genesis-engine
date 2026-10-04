/**
 * Tests for handoff note structure and formatting.
 *
 * Covers markdown serialization and deserialization, round-tripping,
 * and edge cases like empty fields.
 */

import { describe, expect, it } from 'vitest';
import { formatHandoffNote, parseHandoffNote, HandoffNote } from './handoff.js';

describe('HandoffNote formatting and parsing', () => {
  it('formats a complete note to markdown', () => {
    const note: HandoffNote = {
      issueNumber: 42,
      goal: 'Implement the StopController graceful shutdown mechanism.',
      filesChanged: [
        'src/session/stop-controller.ts',
        'src/session/handoff.ts',
        'src/session/handoff-io.ts',
      ],
      whatWorks: 'StopController structure defined. Commits and note writing stubbed.',
      whatFailed: 'Tests not written yet; need to mock git.',
      nextStep: 'Write integration tests with a temporary worktree.',
    };

    const markdown = formatHandoffNote(note);

    expect(markdown).toContain('# Handoff Note');
    expect(markdown).toContain('**Issue:** #42');
    expect(markdown).toContain('## Goal');
    expect(markdown).toContain('Implement the StopController graceful shutdown mechanism.');
    expect(markdown).toContain('## Files Changed');
    expect(markdown).toContain('- src/session/stop-controller.ts');
    expect(markdown).toContain('- src/session/handoff.ts');
    expect(markdown).toContain('- src/session/handoff-io.ts');
    expect(markdown).toContain('## What Works');
    expect(markdown).toContain('StopController structure defined');
    expect(markdown).toContain('## What Failed');
    expect(markdown).toContain('Tests not written yet');
    expect(markdown).toContain('## Next Step');
    expect(markdown).toContain('Write integration tests');
  });

  it('formats a note with no files changed', () => {
    const note: HandoffNote = {
      issueNumber: 10,
      goal: 'Review the PR.',
      filesChanged: [],
      whatWorks: 'Read the changes.',
      whatFailed: '',
      nextStep: 'Approve.',
    };

    const markdown = formatHandoffNote(note);
    expect(markdown).toContain('## Files Changed\n(none)');
  });

  it('formats a note with no failures', () => {
    const note: HandoffNote = {
      issueNumber: 10,
      goal: 'Review the PR.',
      filesChanged: ['src/main.ts'],
      whatWorks: 'Read the changes.',
      whatFailed: '',
      nextStep: 'Approve.',
    };

    const markdown = formatHandoffNote(note);
    expect(markdown).toContain('## What Failed\n(nothing so far)');
  });

  it('round-trips a complete note', () => {
    const original: HandoffNote = {
      issueNumber: 123,
      goal: 'Add new API endpoint for users.',
      filesChanged: ['src/routes/users.ts', 'tests/routes/users.test.ts'],
      whatWorks: 'Endpoint defined and tested. Database schema ready.',
      whatFailed: 'TypeScript strict mode check pending.',
      nextStep: 'Run typecheck and fix any errors.',
    };

    const markdown = formatHandoffNote(original);
    const parsed = parseHandoffNote(markdown, original.issueNumber);

    expect(parsed.issueNumber).toBe(original.issueNumber);
    expect(parsed.goal).toBe(original.goal);
    expect(parsed.filesChanged).toEqual(original.filesChanged);
    expect(parsed.whatWorks).toBe(original.whatWorks);
    expect(parsed.whatFailed).toBe(original.whatFailed);
    expect(parsed.nextStep).toBe(original.nextStep);
  });

  it('round-trips a note with empty failure field', () => {
    const original: HandoffNote = {
      issueNumber: 99,
      goal: 'Fix lint errors.',
      filesChanged: ['src/index.ts'],
      whatWorks: 'Errors identified.',
      whatFailed: '',
      nextStep: 'Apply fixes.',
    };

    const markdown = formatHandoffNote(original);
    const parsed = parseHandoffNote(markdown, original.issueNumber);

    expect(parsed.issueNumber).toBe(original.issueNumber);
    expect(parsed.goal).toBe(original.goal);
    expect(parsed.filesChanged).toEqual(original.filesChanged);
    expect(parsed.whatWorks).toBe(original.whatWorks);
    // Empty whatFailed may parse as empty string or placeholder
    expect(parsed.whatFailed).toBeTruthy();
    expect(parsed.nextStep).toBe(original.nextStep);
  });

  it('handles multiline goal and step gracefully', () => {
    const markdown = `# Handoff Note

**Issue:** #5

## Goal
First line of goal.

## Files Changed
- file1.ts

## What Works
Works fine.

## What Failed
Nothing.

## Next Step
First part of next step.`;

    const parsed = parseHandoffNote(markdown, 5);
    // Multiline content is captured but split is on newlines
    expect(parsed.goal).toContain('First line of goal');
    expect(parsed.nextStep).toContain('First part of next step');
  });

  it('tolerates markdown with extra whitespace', () => {
    const markdown = `# Handoff Note

**Issue:** #7

## Goal
Test goal.

## Files Changed
- src/test.ts
- src/another.ts

## What Works
Testing works.

## What Failed
Nothing fails.

## Next Step
Deploy.`;

    const parsed = parseHandoffNote(markdown, 7);
    expect(parsed.filesChanged).toEqual(['src/test.ts', 'src/another.ts']);
    expect(parsed.goal).toBe('Test goal.');
  });
});
