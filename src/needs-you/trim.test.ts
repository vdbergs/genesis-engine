import { describe, expect, it } from 'vitest';
import { trimNotes } from './trim.js';

describe('trimNotes', () => {
  it('drops blank notes', () => {
    expect(trimNotes(['  ', '\n\n', 'keep me'])).toEqual(['keep me']);
  });

  it('keeps the first few lines and marks the rest', () => {
    expect(trimNotes(['a\nb\nc\nd'])).toEqual(['a b c …']);
  });

  it('bounds length without splitting a surrogate pair', () => {
    const [text] = trimNotes(['😀'.repeat(500)]);
    expect(Array.from(text)).toHaveLength(400);
    expect(text.endsWith('😀…')).toBe(true);
  });
});
