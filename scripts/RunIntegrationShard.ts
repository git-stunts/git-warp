#!/usr/bin/env node
import './RequireDockerTests.ts';
import { BaseSequencer, createVitest, parseCLI, type CliOptions, type TestSpecification } from 'vitest/node';
import { DEFAULT_INTEGRATION_WEIGHT, INTEGRATION_TEST_WEIGHTS } from './test-shards/IntegrationTestWeights.ts';
import PlannedShard from './test-shards/PlannedShard.ts';
import ShardSelection from './test-shards/ShardSelection.ts';
import { coverageRunCompleted } from './coverage-ratchet.ts';

// The integration lane of `test-node (22)`: every integration file except the two files that
// have their own lanes (test:integration:convergence and test:integration:attachment-bats).
const INTEGRATION_LANE = 'test/integration';
const INTEGRATION_LANE_EXCLUDES = [
  'test/integration/api/content-attachment.test.ts',
  'test/integration/application/WriterFrontierConvergence.integration.test.ts',
];
const WORKERS_PER_SHARD = 2;

/**
 * Runs shard `<index>/<count>` of the integration lane, partitioned by measured file
 * durations (`TestShardPlan`), with the shard's files started heaviest first.
 */
async function runIntegrationShard(): Promise<void> {
  const [shardArgument, ...args] = process.argv.slice(2);
  const selection = ShardSelection.parse(shardArgument);
  const cli = ['vitest', 'run', INTEGRATION_LANE, ...INTEGRATION_LANE_EXCLUDES.flatMap((path) => ['--exclude', path]), ...args];
  const { filter, options } = parseCLI(cli);
  const shard = await planShard(selection, filter, options);
  console.log(`integration-shard: shard ${selection.toString()} runs ${shard.specifications.length} of ${shard.laneSize} files`);
  const order = new Map(shard.moduleIds.map((moduleId, rank) => [moduleId, rank]));
  const vitest = await createVitest('test', {
    ...options, ...laneOptions(),
    sequence: { ...options.sequence, sequencer: plannedOrderSequencer(order) },
  });
  try {
    const result = await vitest.start([...shard.moduleIds]);
    if (!coverageRunCompleted(shard.specifications, result.testModules) || result.unhandledErrors.length > 0
      || Number(process.exitCode ?? 0) !== 0) {
      console.error(`integration-shard: shard ${selection.toString()} incomplete or failed`);
      process.exitCode = 1;
    }
  } finally {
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

/** A sequencer that starts the files in plan order, so the heaviest file starts first. */
function plannedOrderSequencer(order: ReadonlyMap<string, number>): typeof BaseSequencer {
  return class PlannedOrderSequencer extends BaseSequencer {
    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
      return await Promise.resolve([...files].sort((a, b) => rankOf(order, a) - rankOf(order, b)));
    }
  };
}

function rankOf(order: ReadonlyMap<string, number>, specification: TestSpecification): number {
  return order.get(specification.moduleId) ?? order.size;
}

try {
  await runIntegrationShard();
} catch (error) {
  console.error('integration-shard: run failed', error);
  process.exitCode = 1;
}
