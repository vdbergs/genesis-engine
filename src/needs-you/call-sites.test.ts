/**
 * Static check: every place that raises needs-you says why, with a code from NEEDS_YOU_REASONS.
 * A new unlabeled site (or one that moves) fails here, so add it to EXPECTED on purpose.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEEDS_YOU_REASONS } from './reasons.js';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

/** Raising sites: a notifier send, a run_progress event, or a call into the handlers. */
const SITE = /type: 'needs_you'|stage: 'needs_you'|handleNeedsYou\(|\.needsYou\(|reason: 'headroom-down'|Needs-you reason: /g;

/** How many sites each file has, and for sites passing a variable, that it is typed as a reason. */
const EXPECTED: Record<string, number> = {
  'src/board/flight.ts': 1,
  'src/chief-engineer/actions.ts': 1,
  'src/run/compose.ts': 1,
  'src/run/realRunner.ts': 3,
  'src/runner/issueRunner.ts': 2,
  'src/chief-engineer/index.ts': 2,
  'src/run/loop.ts': 1,
  'src/supervisor/cli.ts': 1,
};

/** Sites that pass a reason through from the caller; the caller's value is typed NeedsYouReason. */
const PASS_THROUGH = [/stage: 'needs_you', reason,/, /reason \}\)/, /summary, reason \}/, /reason: NeedsYouReason/, /, reason\)/, /\.needsYou\(\s*$/m, /reason\);$/, /: ladderExhaustedReason/, /notify, reason, '/, /: RESTART_REASONS\[kind\]/];

describe('needs-you call sites', () => {
  const found = new Map<string, string[]>();
  for (const file of sourceFiles('src')) {
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((l, i) => {
      SITE.lastIndex = 0;
      if (!SITE.test(l)) return;
      // The reason may sit a few lines below the call's first line.
      const window = lines.slice(i, i + 6).join('\n');
      const key = file.split('\\').join('/');
      found.set(key, [...(found.get(key) ?? []), window]);
    });
  }

  it('finds the known sites', () => {
    const counts = Object.fromEntries(
      [...found].filter(([file]) => !file.startsWith('src/needs-you/') && !file.startsWith('src/notify/') && !file.startsWith('src/events/')).map(([file, sites]) => [file, sites.length]),
    );
    for (const [file, count] of Object.entries(EXPECTED)) expect(counts[file], file).toBeGreaterThanOrEqual(count);
  });

  it('gives every site a reason: a listed code or a typed pass-through', () => {
    const codes = NEEDS_YOU_REASONS.map((r) => `'${r}'`);
    for (const [file, sites] of found) {
      if (file.startsWith('src/needs-you/') || file.startsWith('src/notify/') || file.startsWith('src/events/')) continue;
      for (const site of sites) {
        const literal = codes.some((c) => site.includes(c)) || /Needs-you reason: (headroom-down)/.test(site);
        const passThrough = PASS_THROUGH.some((re) => re.test(site));
        expect(literal || passThrough, `${file}: ${site}`).toBe(true);
      }
    }
  });

  it('has no site that still raises the fallback reason', () => {
    for (const [file, sites] of found) {
      if (file.startsWith('src/needs-you/') || file.startsWith('src/notify/') || file.startsWith('src/events/')) continue;
      for (const site of sites) expect(site, `${file}: ${site}`).not.toMatch(/reason: 'other'|, 'other'\)/);
    }
  });
});
