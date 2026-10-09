/**
 * Line assignment: each running ticket holds one of the factory's lines ("Line 1" ... "Line N")
 * until it ends, so a ticket never jumps lines between snapshots.
 *
 * `buildSnapshot` is pure, so the memory of who holds which line lives here, owned by the server.
 */

/** The key a ticket is remembered by. */
function ticketKey(factory: string, issue: number): string {
  return `${factory}#${issue}`;
}

export class LineAssigner {
  /** Zero-based line per running ticket. */
  private readonly lines = new Map<string, number>();

  /**
   * Settle the lines for the tickets running now: ended tickets free theirs, the others keep
   * theirs, new ones take the lowest free line. A ticket beyond `lineCount` gets no line.
   */
  assign(running: ReadonlyArray<{ factory: string; issue: number }>, lineCount: number): Map<string, number> {
    const keys = new Set(running.map((r) => ticketKey(r.factory, r.issue)));
    for (const key of [...this.lines.keys()]) {
      if (!keys.has(key) || this.lines.get(key)! >= lineCount) this.lines.delete(key);
    }
    // Lines are per factory: each project has its own row of lines.
    const taken = new Set([...this.lines].map(([key, line]) => `${key.slice(0, key.lastIndexOf('#'))}:${line}`));
    for (const r of running) {
      const key = ticketKey(r.factory, r.issue);
      if (this.lines.has(key)) continue;
      for (let line = 0; line < lineCount; line++) {
        if (taken.has(`${r.factory}:${line}`)) continue;
        this.lines.set(key, line);
        taken.add(`${r.factory}:${line}`);
        break;
      }
    }
    return new Map(this.lines);
  }

  /** The zero-based line a ticket held at the last `assign`, if any. */
  lineOf(factory: string, issue: number): number | undefined {
    return this.lines.get(ticketKey(factory, issue));
  }
}
