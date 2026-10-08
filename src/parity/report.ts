import type { ParityResult } from './manifest.js';

export function renderParityReport(result: ParityResult): string {
  if (result.ok) return 'ready to retire\n';
  const lines = result.gaps.map((g) => `  ${g.duty} [${g.status}] replacement: ${g.replacement}`);
  return [`${result.gaps.length} gaps:`, ...lines, ''].join('\n');
}
