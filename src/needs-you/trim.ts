/** Limits that keep reviewer notes readable in summaries and PR comments. */
const MAX_NOTE_LINES = 3;
const MAX_NOTE_CHARS = 400;

/** Trim each note to a few lines and a bounded length; blank notes are dropped. */
export function trimNotes(notes: string[]): string[] {
  return notes
    .map((note) => {
      const lines = note.trim().split(/\r?\n/).filter((line) => line.trim() !== '');
      let text = lines.slice(0, MAX_NOTE_LINES).join(' ');
      // Slice by code point so a surrogate pair is never split.
      const chars = Array.from(text);
      if (chars.length > MAX_NOTE_CHARS) text = `${chars.slice(0, MAX_NOTE_CHARS - 1).join('')}…`;
      else if (lines.length > MAX_NOTE_LINES) text += ' …';
      return text;
    })
    .filter((text) => text !== '');
}
