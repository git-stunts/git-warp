// SPDX-License-Identifier: Apache-2.0

/**
 * The coverage tests that read the built `dist/` of their container. In CI only shard 1 builds it,
 * so the plan puts these files there. Any other shard has no `dist/`, so a test that reads it and
 * is not in this list fails there: add its path.
 */
export const DISTRIBUTION_TESTS: ReadonlySet<string> = new Set([
  'test/unit/scripts/public-surface-package.test.ts',
  'test/unit/scripts/release-artifact-command.test.ts',
]);

/** The seconds that the build delays the first test of shard 1 (CI runs of git-stunts/git-warp#1662). */
export const DISTRIBUTION_BUILD_SECONDS = 25;
