/** Limits that keep reviewer notes readable in summaries and PR comments. */
const MAX_NOTE_LINES = 3;
const MAX_NOTE_CHARS = 400;

/** Trim each note to a few lines and a bounded length. */
export function trimNotes(notes: string[]): string[] {
  return notes.map((note) => {
    const lines = note.trim().split(/\r?\n/).filter((line) => line.trim() !== '');
    let text = lines.slice(0, MAX_NOTE_LINES).join(' ');
    if (text.length > MAX_NOTE_CHARS) text = `${text.slice(0, MAX_NOTE_CHARS - 1)}…`;
    else if (lines.length > MAX_NOTE_LINES) text += ' …';
    return text;
  });
}
