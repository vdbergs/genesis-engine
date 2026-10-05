/**
 * Generate a PR title that includes the issue title and round number.
 *
 * Formats: '<issue title> (#<issue>, round N)' or falls back to
 * 'Genesis: work on #N (round M)' if title is unavailable.
 */

const DEFAULT_MAX_LENGTH = 256;

/**
 * Build a pull request title from an issue title, number, and round number.
 *
 * @param issueTitle - The GitHub issue title; if falsy, uses fallback format
 * @param issueNumber - The GitHub issue number
 * @param round - The worker round number
 * @param maxLength - Maximum length of the title (default: 256)
 * @returns Formatted PR title
 */
export function buildPRTitle(issueTitle: string | undefined, issueNumber: number, round: number, maxLength: number = DEFAULT_MAX_LENGTH): string {
  // Fallback when title is not available
  if (!issueTitle) {
    return `Genesis: work on #${issueNumber} (round ${round})`;
  }

  // Build the desired title: '<issue title> (#<issue>, round N)'
  const suffix = ` (#${issueNumber}, round ${round})`;
  const desiredTitle = `${issueTitle}${suffix}`;

  // If it fits within max length, return as-is
  if (desiredTitle.length <= maxLength) {
    return desiredTitle;
  }

  // Truncate the issue title to fit, preserving the suffix
  const availableForTitle = maxLength - suffix.length;
  if (availableForTitle < 1) {
    // Edge case: suffix is too long to fit; just use the fallback
    return `Genesis: work on #${issueNumber} (round ${round})`;
  }

  const truncatedTitle = issueTitle.substring(0, availableForTitle);
  return `${truncatedTitle}${suffix}`;
}
