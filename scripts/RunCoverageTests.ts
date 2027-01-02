#!/usr/bin/env node
import './RequireDockerTests.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createVitest, parseCLI, type CliOptions, type TestSpecification, type Vitest } from 'vitest/node';
import { coverageRunCompleted } from './coverage-ratchet.ts';
import { applyLineRatchet } from './coverage-runner/ApplyLineRatchet.ts';
import CoverageShardBlobs, { COVERAGE_SHARD_DIRECTORY } from './coverage-runner/CoverageShardBlobs.ts';
import { COVERAGE_TEST_WEIGHTS, DEFAULT_COVERAGE_WEIGHT } from './test-shards/CoverageTestWeights.ts';
import { DISTRIBUTION_BUILD_SECONDS, DISTRIBUTION_TESTS } from './test-shards/DistributionTests.ts';
import PeakMemory from './test-shards/PeakMemory.ts';
import { plannedOrderSequencer } from './test-shards/PlannedOrderSequencer.ts';
import PlannedShard from './test-shards/PlannedShard.ts';
import ShardSelection from './test-shards/ShardSelection.ts';

const COVERAGE_INCLUDE = [
  'test/unit/**/*.{test,spec}.?(c|m)[jt]s?(x)',
  'test/conformance/v18*Optic*.test.ts',
  'test/integration/application/Runtime.entityAdmissionInventory.integration.test.ts',
];
const INSTRUMENTED_WORKERS = 1;
/**
 * A shard has a hosted runner of 4 CPUs to itself; a full run can share a container of 2 CPUs (#882).
 * With three workers, a test that takes 35 to 47 s went over its limit of 60 s (CI run 52810222763).
 */
const WORKERS_PER_SHARD = 2;
/** The coverage is processed after the last test, when every CPU of the runner is idle. */
const SHARD_PROCESSING_CONCURRENCY = 4;
const COVERAGE_PROCESSING_CONCURRENCY = 1;
const FULL_REPORTERS = ['text', 'html', 'clover', 'json', 'json-summary'];
/** A shard measures part of the suite; only the merged report applies the threshold. */
const SHARD_REPORTERS = ['json-summary'];
const NO_THRESHOLD = 0;
const MODES = 'expected ratchet or report mode, shard <index>/<count>, or merge <count>';

/** The terminal state of one coverage run. */
type RunOutcome = Awaited<ReturnType<Vitest['start']>>;

async function runCoverageTests(): Promise<void> {
  const [intent, ...args] = process.argv.slice(2);
  if (intent === 'shard') {
    await runShard(ShardSelection.parse(args[0]), args.slice(1));
    return;
  }
  if (intent === 'merge') {
    await runMerge(CoverageShardBlobs.parseCount(args[0]), args.slice(1));
    return;
  }
  if (intent !== 'ratchet' && intent !== 'report') throw new Error(`coverage-tests: ${MODES}`);
  const ratchetRequested = intent === 'ratchet' && args.length === 0;
  const configurationPath = resolve('vitest.config.ts');
  const baseline = readFileSync(configurationPath, 'utf8');
  const { filter, options } = parseCLI(['vitest', 'run', ...args]);
  const vitest = await createVitest('test', coverageOptions(options, FULL_REPORTERS));
  logWorkers(INSTRUMENTED_WORKERS, COVERAGE_PROCESSING_CONCURRENCY);
  try {
    const selected = await vitest.getRelevantTestSpecifications(filter);
    const result = await vitest.start(filter);
    if (!await runSucceeded(vitest, selected, result)) {
      console.error('coverage-tests: incomplete or failed run; coverage ratchet unchanged');
      process.exitCode = 1;
      return;
    }
    console.log(`coverage-tests: complete (${selected.length} files); zero errors`);
    if (ratchetRequested) await updateRatchet(configurationPath, baseline, vitest.config.coverage.reportsDirectory);
    else console.log('coverage-tests: reporting only; coverage ratchet unchanged');
  } finally {
    await vitest.close();
  }
}

/**
 * Runs shard `selection` of the coverage suite in the order of the plan, and writes its results
 * and coverage map as a Vitest blob report for `runMerge`.
 */
async function runShard(selection: ShardSelection, args: readonly string[]): Promise<void> {
  const { filter, options } = parseCLI(['vitest', 'run', ...args]);
  const blob = join(COVERAGE_SHARD_DIRECTORY, CoverageShardBlobs.fileFor(selection));
  const shard = await planShard(selection, filter, options);
  const base = coverageOptions(options, SHARD_REPORTERS);
  const vitest = await createVitest('test', {
    ...base, maxWorkers: WORKERS_PER_SHARD, fileParallelism: true,
    sequence: { ...options.sequence, sequencer: plannedOrderSequencer(shard.moduleIds) },
    reporters: ['default', ['blob', { outputFile: blob }]],
    coverage: { ...base.coverage, processingConcurrency: SHARD_PROCESSING_CONCURRENCY, thresholds: { ...base.coverage?.thresholds, lines: NO_THRESHOLD } },
  });
  logWorkers(WORKERS_PER_SHARD, SHARD_PROCESSING_CONCURRENCY);
  const memory = PeakMemory.start();
  try {
    const result = await vitest.start([...shard.moduleIds]);
    if (!await runSucceeded(vitest, shard.specifications, result)) {
      console.error(`coverage-tests: shard ${selection.toString()} incomplete or failed`);
      process.exitCode = 1;
      return;
    }
    console.log(`coverage-tests: shard ${selection.toString()} complete (${shard.specifications.length} of `
      + `${shard.laneSize} files); zero errors; blob ${blob}`);
  } finally {
    console.log(memory.stop());
    await vitest.close();
  }
}

async function planShard(selection: ShardSelection, filter: readonly string[], options: CliOptions): Promise<PlannedShard> {
  const listing = await createVitest('test', coverageOptions(options, SHARD_REPORTERS));
  try {
    return PlannedShard.select(await listing.getRelevantTestSpecifications([...filter]), {
      root: listing.config.root, selection, workersPerShard: WORKERS_PER_SHARD,
      weights: COVERAGE_TEST_WEIGHTS, defaultWeight: DEFAULT_COVERAGE_WEIGHT,
      firstShard: { paths: DISTRIBUTION_TESTS, preparation: DISTRIBUTION_BUILD_SECONDS },
    });
  } finally {
    await listing.close();
  }
}

/**
 * Merges the blob reports of all `count` shards into one report, refuses an incomplete
 * shard set or an incomplete file set, and applies the configured threshold. Report only.
 */
async function runMerge(count: number, args: readonly string[]): Promise<void> {
  CoverageShardBlobs.verify(readdirSync(COVERAGE_SHARD_DIRECTORY), count);
  const { filter, options } = parseCLI(['vitest', 'run', ...args]);
  const vitest = await createVitest('test', coverageOptions(options, FULL_REPORTERS));
  try {
    const selected = await vitest.getRelevantTestSpecifications(filter);
    const result = await vitest.mergeReports(COVERAGE_SHARD_DIRECTORY);
    if (!await runSucceeded(vitest, selected, result)) {
      console.error('coverage-tests: incomplete or failed merge; coverage ratchet unchanged');
      process.exitCode = 1;
      return;
    }
    console.log(`coverage-tests: merged ${count} shards; complete (${selected.length} files); zero errors`);
    console.log('coverage-tests: reporting only; coverage ratchet unchanged');
  } finally {
    await vitest.close();
  }
}

function coverageOptions(options: CliOptions, reporter: readonly string[]): CliOptions {
  return {
    ...options, run: true, watch: false, allowOnly: false, passWithNoTests: false,
    include: COVERAGE_INCLUDE, maxWorkers: INSTRUMENTED_WORKERS, fileParallelism: false,
    coverage: {
      ...options.coverage, enabled: true, processingConcurrency: COVERAGE_PROCESSING_CONCURRENCY,
      reporter: [...reporter],
      thresholds: { ...options.coverage?.thresholds, autoUpdate: false },
    },
  };
}

function logWorkers(workers: number, processing: number): void {
  console.log(`coverage-tests: instrumented workers=${workers}; processing concurrency=${processing}`);
}

/** Every selected file reached a terminal result, nothing errored, teardown succeeded and no exit code was set. */
async function runSucceeded(vitest: Vitest, selected: readonly TestSpecification[], result: RunOutcome): Promise<boolean> {
  const teardownFailed = await closeVitest(vitest);
  return !teardownFailed && coverageRunCompleted(selected, result.testModules) && result.unhandledErrors.length === 0
    && vitest.state.getUnhandledErrors().length === 0 && Number(process.exitCode ?? 0) === 0;
}

/** Vitest reports teardown errors through its logger rather than rejecting close(). */
async function closeVitest(vitest: Vitest): Promise<boolean> {
  let failed = false;
  const error = vitest.logger.error.bind(vitest.logger);
  const original = vitest.logger.error;
  vitest.logger.error = (...args) => { failed = true; error(...args); };
  try {
    await vitest.close();
    return failed;
  } finally {
    vitest.logger.error = original;
  }
}

async function updateRatchet(path: string, baseline: string, reportsDirectory: string): Promise<void> {
  const percentage = await applyLineRatchet(path, baseline, resolve(reportsDirectory, 'coverage-summary.json'));
  if (percentage === null) return;
  console.log(`coverage-tests: completed full-suite line ratchet raised from measured ${percentage}% less one reporting step`);
}

try {
  await runCoverageTests();
} catch (error) {
  console.error('coverage-tests: run failed; coverage ratchet unchanged', error);
  process.exitCode = 1;
}
