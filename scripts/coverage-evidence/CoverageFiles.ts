// SPDX-License-Identifier: Apache-2.0

import { matchesGlob } from 'node:path';

/** The files that a coverage run measures. `vitest.config.ts` and the touched-line gate both read these patterns. */
export const COVERAGE_INCLUDE: readonly string[] = Object.freeze(['src/**/*.ts']);
export const COVERAGE_EXCLUDE: readonly string[] = Object.freeze(['src/ports/**/*.ts', 'src/**/*.d.ts']);

/** A dot at the start of a path segment. */
const LEADING_DOT = /(?<=^|\/)\./gu;

/** True when a full coverage run reports the repository-relative `path`, also when no test loads it. */
export function isMeasured(path: string): boolean {
  // Vitest lets `*` and `**` match a name that starts with a dot, and matchesGlob does not.
  const visible = path.replace(LEADING_DOT, '_');
  const matches = (pattern: string): boolean => matchesGlob(visible, pattern);
  return COVERAGE_INCLUDE.some(matches) && !COVERAGE_EXCLUDE.some(matches);
}
