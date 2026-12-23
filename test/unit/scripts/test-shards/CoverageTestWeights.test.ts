import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { COVERAGE_TEST_WEIGHTS, DEFAULT_COVERAGE_WEIGHT } from '../../../../scripts/test-shards/CoverageTestWeights.ts';
import TestShardPlan from '../../../../scripts/test-shards/TestShardPlan.ts';

// Oracle: the coverage shard logs of 24 CI runs of 2026-12-21 and 2026-12-22 (git-stunts/git-warp#1341).
// Without weights the plan dealt the coverage suite out in path order. The Vitest run of the
// slowest shard then took 457 s against 354 s for the mean shard (medians), and the required
// coverage-threshold job waits for the slowest shard. 70 of about 1,270 files held 85 % of the
// test time, so a table of those files is enough to balance the shards.

const UNIT_ROOT = 'test/unit';
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SHARDS = 4;
const INSTRUMENTED_WORKERS = 1;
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

  it('holds whole seconds above the default weight', () => {
    expect(Number.isSafeInteger(DEFAULT_COVERAGE_WEIGHT) && DEFAULT_COVERAGE_WEIGHT > 0).toBe(true);
    expect([...COVERAGE_TEST_WEIGHTS.values()]
      .every((seconds) => Number.isSafeInteger(seconds) && seconds > DEFAULT_COVERAGE_WEIGHT)).toBe(true);
  });

  it('still describes the suite: at most one key in five names no current file', () => {
    const stale = COVERAGE_TEST_WEIGHTS.size - current.length;

    expect(COVERAGE_TEST_WEIGHTS.size).toBeGreaterThan(0);
    expect(stale / COVERAGE_TEST_WEIGHTS.size).toBeLessThanOrEqual(MAXIMUM_STALE_SHARE);
  });

  it('plans the suite into shards whose modeled times differ by at most the slowest file', () => {
    const plan = TestShardPlan.partition({
      paths: lane, count: SHARDS, workersPerShard: INSTRUMENTED_WORKERS,
      weights: COVERAGE_TEST_WEIGHTS, defaultWeight: DEFAULT_COVERAGE_WEIGHT,
    });
    const weightOf = (path: string): number => COVERAGE_TEST_WEIGHTS.get(path) ?? DEFAULT_COVERAGE_WEIGHT;
    const slowest = Math.max(...lane.map(weightOf));
    const shardTimes = plan.shards.map((shard) => shard.reduce((sum, path) => sum + weightOf(path), 0));

    expect(plan.shards.flat().sort()).toEqual(lane);
    // The plan gives each file, heaviest first, to the shard with the least load, so two
    // shards never differ by more than the heaviest file.
    expect(Math.max(...shardTimes) - Math.min(...shardTimes)).toBeLessThanOrEqual(slowest);
  });
});
