/**
 * Scans a tree for references to the Phase 1 seed factory (issue #209).
 * The search term is built by concatenation so this package does not trip its own scan.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const TERM = 'cube' + 'farm';

export type ReferenceKind = 'import' | 'cli' | 'config' | 'env' | 'mention';

export interface Reference {
  /** Path relative to the scan root, always with forward slashes. */
  file: string;
  line: number;
  kind: ReferenceKind;
  /** The trimmed line text. */
  text: string;
}

/** Directories never scanned. */
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.genesis', '.state']);
const SKIP_FILES = new Set(['package-lock.json']);
const BINARY_EXT = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|glb|gltf|zip|pdf)$/i;

/**
 * Paths (relative to the scan root, forward slashes; a trailing slash means a directory)
 * that are never scanned.
 */
export const SCAN_EXCLUDES = [
  // Deliberate references used as test fixtures.
  'tests/fixtures/legacy-inventory/',
  // The allowlist names every accepted reference by design.
  'legacy-allowlist.yaml',
  // The parity manifest has to name the seed factory it tracks.
  'docs/parity-manifest.yaml',
  // The generated report quotes every hit, so scanning it would add new hits on each run.
  'docs/legacy-inventory.md',
];

const IMPORT = new RegExp(`\\b(import|require|from)\\b.*${TERM}`, 'i');
const CLI = new RegExp(`npx\\s+(--?\\w+\\s+)*${TERM}|start-${TERM}|\\b${TERM}\\s+(start|init|run|serve|status)\\b`, 'i');
const CONFIG = new RegExp(`^\\s*["']?${TERM}["']?\\s*:`, 'i');
const ENV = new RegExp(`${TERM}_\\w+`, 'i');
const ANY = new RegExp(TERM, 'i');

export function classify(line: string): ReferenceKind | null {
  if (!ANY.test(line)) return null;
  if (IMPORT.test(line)) return 'import';
  if (CLI.test(line)) return 'cli';
  if (CONFIG.test(line)) return 'config';
  if (ENV.test(line)) return 'env';
  return 'mention';
}

function walk(root: string, dir: string, excludes: string[], out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(root, path).split('\\').join('/');
    if (entry.isDirectory()) {
      // `.test-*` are scratch folders other tests create in the repo and delete while this runs.
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.test-') || excludes.includes(rel + '/')) continue;
      walk(root, path, excludes, out);
    } else if (!SKIP_FILES.has(entry.name) && !BINARY_EXT.test(entry.name) && !excludes.includes(rel)) {
      out.push(rel);
    }
  }
}

/** Every reference under `root`, sorted by file then line. */
export function scanTree(root: string, excludes: string[] = SCAN_EXCLUDES): Reference[] {
  const files: string[] = [];
  walk(root, root, excludes, files);
  files.sort();
  const refs: Reference[] = [];
  for (const file of files) {
    readFileSync(join(root, file), 'utf8')
      .split(/\r?\n/)
      .forEach((text, i) => {
        const kind = classify(text);
        if (kind) refs.push({ file, line: i + 1, kind, text: text.trim() });
      });
  }
  return refs;
}
