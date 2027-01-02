#!/usr/bin/env node
import './RequireDockerTests.ts';
import { join } from 'node:path';
import { createVitest, parseCLI, type CliOptions } from 'vitest/node';
import { DEFAULT_INTEGRATION_WEIGHT, INTEGRATION_TEST_WEIGHTS } from './test-shards/IntegrationTestWeights.ts';
import PeakMemory from './test-shards/PeakMemory.ts';
import { plannedOrderSequencer } from './test-shards/PlannedOrderSequencer.ts';
import PlannedShard from './test-shards/PlannedShard.ts';
import ShardSelection from './test-shards/ShardSelection.ts';
import { coverageRunCompleted } from './coverage-ratchet.ts';

// The integration lane of `test-node (22)`: every integration file except the one file that
// runs in the lane test:integration:attachment-bats.
const INTEGRATION_LANE = 'test/integration';
const INTEGRATION_LANE_EXCLUDES = ['test/integration/api/content-attachment.test.ts'];
/**
 * The files start many Git processes. With three workers on a runner of 4 CPUs, one test of 64
 * writes went over its limit of 60 s (CI run 52807180884).
 */
const WORKERS_PER_SHARD = 2;
/** The directory of the blob reports, from which `npm run test:weights` measures the files again. */
const REPORT_DIRECTORY = 'integration-shards';

/**
 * Runs shard `<index>/<count>` of the integration lane, partitioned by measured file
 * durations (`TestShardPlan`), with the shard's files started in the order of the plan.
 */
async function runIntegrationShard(): Promise<void> {
  const [shardArgument, ...args] = process.argv.slice(2);
  const selection = ShardSelection.parse(shardArgument);
  const cli = ['vitest', 'run', INTEGRATION_LANE, ...INTEGRATION_LANE_EXCLUDES.flatMap((path) => ['--exclude', path]), ...args];
  const { filter, options } = parseCLI(cli);
  const shard = await planShard(selection, filter, options);
  console.log(`integration-shard: shard ${selection.toString()} runs ${shard.specifications.length} of ${shard.laneSize} files`);
  const outputFile = join(REPORT_DIRECTORY, `blob-${String(selection.index)}-${String(selection.count)}.json`);
  const vitest = await createVitest('test', {
    ...options, ...laneOptions(), reporters: ['default', ['blob', { outputFile }]],
    sequence: { ...options.sequence, sequencer: plannedOrderSequencer(shard.moduleIds) },
  });
  const memory = PeakMemory.start();
  try {
    const result = await vitest.start([...shard.moduleIds]);
    if (!coverageRunCompleted(shard.specifications, result.testModules) || result.unhandledErrors.length > 0
      || Number(process.exitCode ?? 0) !== 0) {
      console.error(`integration-shard: shard ${selection.toString()} incomplete or failed`);
      process.exitCode = 1;
    }
  } finally {
    console.log(memory.stop());
    await vitest.close();
  }
}

async function planShard(selection: ShardSelection, filter: readonly string[], options: CliOptions): Promise<PlannedShard> {
  const listing = await createVitest('test', { ...options, ...laneOptions() });
  try {
    return PlannedShard.select(await listing.getRelevantTestSpecifications([...filter]), {
      root: listing.config.root, selection, workersPerShard: WORKERS_PER_SHARD,
      weights: INTEGRATION_TEST_WEIGHTS, defaultWeight: DEFAULT_INTEGRATION_WEIGHT,
    });
  } finally {
    await listing.close();
  }
}

function laneOptions(): CliOptions {
  return { run: true, watch: false, allowOnly: false, passWithNoTests: false, maxWorkers: WORKERS_PER_SHARD };
}

try {
  await runIntegrationShard();
} catch (error) {
  console.error('integration-shard: run failed', error);
  process.exitCode = 1;
}
