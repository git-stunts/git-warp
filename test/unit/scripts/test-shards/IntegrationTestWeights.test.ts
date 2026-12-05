import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEFAULT_INTEGRATION_WEIGHT, INTEGRATION_TEST_WEIGHTS } from '../../../../scripts/test-shards/IntegrationTestWeights.ts';
import TestShardPlan from '../../../../scripts/test-shards/TestShardPlan.ts';

// Oracle: git-stunts/git-warp#1327. The integration shards are planned from measured file
// durations. The table must describe the current suite, and the plan must keep the slowest
// file (WriterFrontierOverflow, 10 to 18 minutes on CI) from delaying any other file.

const LANE_ROOT = 'test/integration';
const OWN_LANES = new Set([
  'test/integration/api/content-attachment.test.ts',
  'test/integration/application/WriterFrontierConvergence.integration.test.ts',
]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SHARDS = 2;
const WORKERS_PER_SHARD = 2;

function laneFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return laneFiles(path);
    return TEST_FILE.test(name) ? [relative('.', path)] : [];
  });
}

describe('integration test weights', () => {
  const lane = laneFiles(LANE_ROOT).filter((path) => !OWN_LANES.has(path)).sort();

  it('names only current files of the integration lane, with positive whole seconds', () => {
    const files = new Set(lane);
    const stale = [...INTEGRATION_TEST_WEIGHTS.keys()].filter((path) => !files.has(path));

    expect(stale).toEqual([]);
    expect([...INTEGRATION_TEST_WEIGHTS.values()].every((seconds) => Number.isSafeInteger(seconds) && seconds > 0)).toBe(true);
    expect(Number.isSafeInteger(DEFAULT_INTEGRATION_WEIGHT) && DEFAULT_INTEGRATION_WEIGHT > 0).toBe(true);
  });

  it('plans the lane so that the slowest file bounds the modeled shard time', () => {
    const plan = TestShardPlan.partition({
      paths: lane, count: SHARDS, workersPerShard: WORKERS_PER_SHARD,
      weights: INTEGRATION_TEST_WEIGHTS, defaultWeight: DEFAULT_INTEGRATION_WEIGHT,
    });
    const weightOf = (path: string): number => INTEGRATION_TEST_WEIGHTS.get(path) ?? DEFAULT_INTEGRATION_WEIGHT;
    const slowest = Math.max(...lane.map(weightOf));
    const shardTimes = plan.shards.map((shard) => shard.reduce((sum, path) => sum + weightOf(path), 0) / WORKERS_PER_SHARD);

    expect(plan.shards.flat().sort()).toEqual(lane);
    // Each shard's average worker load stays at or below the slowest file, so no shard
    // outlasts the shard that runs it.
    expect(Math.max(...shardTimes)).toBeLessThanOrEqual(slowest);
  });
});
