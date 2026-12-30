import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { COVERAGE_TEST_WEIGHTS, DEFAULT_COVERAGE_WEIGHT } from '../../../../scripts/test-shards/CoverageTestWeights.ts';
import { DISTRIBUTION_BUILD_SECONDS, DISTRIBUTION_TESTS } from '../../../../scripts/test-shards/DistributionTests.ts';
import TestShardPlan from '../../../../scripts/test-shards/TestShardPlan.ts';

// Oracle: git-stunts/git-warp#1662. `npm run test:weights` writes the table from the blob reports of CI runs, and the
// shard and worker counts are those of the `coverage-shard` jobs.
//
// Oracle: the coverage shard logs of 24 CI runs of 2026-12-21 and 2026-12-22 (git-stunts/git-warp#1341).
// Without weights the plan dealt the coverage suite out in path order. The Vitest run of the
// slowest shard then took 457 s against 354 s for the mean shard (medians), and the required
// coverage-threshold job waits for the slowest shard. 70 of about 1,270 files held 85 % of the
// test time, so a table of those files is enough to balance the shards.

const UNIT_ROOT = 'test/unit';
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SHARDS = 10;
const WORKERS_PER_SHARD = 2;
/** The modeled time of the longest shard may be at most this much above an equal split. */
const MAXIMUM_IMBALANCE = 0.1;
/**
 * A key that names no current file has no effect on a plan, so a rename or a deletion does
 * not have to update the table. When more than this share of the keys is stale, the table no
 * longer describes the suite: measure again.
 */
const MAXIMUM_STALE_SHARE = 0.2;

function testFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return testFiles(path);
    return TEST_FILE.test(name) ? [relative('.', path)] : [];
  });
}

describe('coverage test weights', () => {
  const current = [...COVERAGE_TEST_WEIGHTS.keys()].filter((path) => existsSync(path));
  const lane = [...new Set([...testFiles(UNIT_ROOT), ...current])].sort();

  it('holds seconds above the default weight', () => {
    expect(Number.isFinite(DEFAULT_COVERAGE_WEIGHT) && DEFAULT_COVERAGE_WEIGHT > 0).toBe(true);
    expect([...COVERAGE_TEST_WEIGHTS.values()]
      .every((seconds) => Number.isFinite(seconds) && seconds > DEFAULT_COVERAGE_WEIGHT)).toBe(true);
  });

  it('still describes the suite: at most one key in five names no current file', () => {
    const stale = COVERAGE_TEST_WEIGHTS.size - current.length;

    expect(COVERAGE_TEST_WEIGHTS.size).toBeGreaterThan(0);
    expect(stale / COVERAGE_TEST_WEIGHTS.size).toBeLessThanOrEqual(MAXIMUM_STALE_SHARE);
  });

  it('plans the suite into shards whose modeled times are near an equal split', () => {
    const plan = TestShardPlan.partition({
      paths: lane, count: SHARDS, workersPerShard: WORKERS_PER_SHARD,
      weights: COVERAGE_TEST_WEIGHTS, defaultWeight: DEFAULT_COVERAGE_WEIGHT,
      firstShard: { paths: DISTRIBUTION_TESTS, preparation: DISTRIBUTION_BUILD_SECONDS },
    });
    const weightOf = (path: string): number => COVERAGE_TEST_WEIGHTS.get(path) ?? DEFAULT_COVERAGE_WEIGHT;
    const shardTimes = plan.shards.map((shard) => shard.reduce((sum, path) => sum + weightOf(path), 0));

    expect(plan.shards.flat().sort()).toEqual(lane);
    // Only shard 1 builds dist/. A listed path that names no file would hide a rename.
    expect(plan.shards[0]).toEqual(expect.arrayContaining([...DISTRIBUTION_TESTS]));
    const equal = shardTimes.reduce((sum, seconds) => sum + seconds, 0) / SHARDS;
    expect(Math.max(...shardTimes) / equal).toBeLessThanOrEqual(1 + MAXIMUM_IMBALANCE);
  });
});
