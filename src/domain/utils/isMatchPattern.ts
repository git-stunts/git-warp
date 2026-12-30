/**
 * Tests whether a value is a valid observer or watch pattern: a non-empty
 * glob string, or a non-empty array of non-empty glob strings.
 *
 * An empty string is refused because no node can have an empty ID, so it
 * could never match.
 */
export function isMatchPattern(pattern: string | readonly string[]): boolean {
  const entries = typeof pattern === 'string' ? [pattern] : pattern;
  return Array.isArray(entries)
    && entries.length > 0
    && entries.every((entry) => typeof entry === 'string' && entry.length > 0);
}
