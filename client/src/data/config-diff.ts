/** What changed between two config documents, and the patch the server's PUT /api/config takes. */

export interface ConfigChange {
  /** Key path, e.g. `['roles', 'worker', 'model']`. */
  path: string[];
  from: unknown;
  /** `undefined` when the key was removed. */
  to: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Leaf-level differences. Arrays (the escalation ladder, alert lists) compare and replace whole. */
export function diffConfig(before: unknown, after: unknown, at: string[] = []): ConfigChange[] {
  // A whole new object (a factory's first tier) reads as its leaves, not as one blob.
  const was = before === undefined && isPlainObject(after) ? {} : before;
  if (isPlainObject(was) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(was), ...Object.keys(after)]);
    return [...keys].flatMap((key) => diffConfig(was[key], after[key], [...at, key]));
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [{ path: at, from: before, to: after }];
}

/** Nest the changes into the patch shape: a removed key becomes `null`. */
export function toPatch(changes: ConfigChange[]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const change of changes) {
    let node = patch;
    change.path.slice(0, -1).forEach((key) => {
      node = (node[key] ??= {}) as Record<string, unknown>;
    });
    node[change.path[change.path.length - 1]!] = change.to === undefined ? null : change.to;
  }
  return patch;
}

/** The dotted form of a path, as the server reports it in field errors. */
export function pathKey(path: string[]): string {
  return path.join('.');
}

/** A value as it reads in the "what will change" list. */
export function formatValue(value: unknown, path: string[] = []): string {
  if (value === undefined) return '(not set)';
  // Every number under usage is a fraction of an allowance; elsewhere numbers stay as they are.
  if (typeof value === 'number' && path[0] === 'usage') {
    return `${Math.round(value * 100)}%`;
  }
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}
