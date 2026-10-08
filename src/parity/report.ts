import type { ParityResult } from './manifest.js';

export function renderParityReport(result: ParityResult): string {
  if (result.ok) return 'ready to retire\n';
  const lines = result.gaps.map((g) => `  ${g.duty} [${g.status}] replacement: ${g.replacement}`);
  return [`${result.gaps.length} gaps:`, ...lines, ''].join('\n');
}

/** The saved report `genesis switchover` checks before it retires the seed factory. The hash ties it to the manifest it was made from. */
export function parityReportJson(result: ParityResult, generatedAt: Date, manifestSha256: string): string {
  return `${JSON.stringify({ generatedAt: generatedAt.toISOString(), ok: result.ok, manifestSha256, gaps: result.gaps }, null, 2)}\n`;
}
