/**
 * Three-state write publication status (#1453).
 *
 * - `'published'`: the write commit is verified published on the writer chain
 *   (retained, unretained, or settlement-indeterminate with a verified commit).
 *   Do not blindly submit the intent again.
 * - `'unpublished'`: the write is known not to have published.
 * - unverified state: publication could not be verified; reconcile before deciding
 *   whether to retry.
 */
export type PublicationStatus = 'published' | 'unpublished' | 'unknown'; // nosemgrep: ts-no-unknown-outside-adapters -- semantic value

/** Frozen canonical tuple of all three `PublicationStatus` values. */
export const PUBLICATION_STATUSES: readonly PublicationStatus[] = Object.freeze([
  'published',
  'unpublished',
  'unknown', // nosemgrep: ts-no-unknown-outside-adapters -- semantic value
]);
