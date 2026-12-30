#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Writes the weight table of a CI lane from the blob reports of its shards (#1662):
//   npm run test:weights -- <coverage|integration> <directory of downloaded shard artifacts>...
// It reads reports and runs no test.

import { globSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createVitest, type TestModule } from 'vitest/node';
import MeasuredTestWeights, { type TestFileSample } from './MeasuredTestWeights.ts';

const BLOB_REPORTS = '**/blob-*.json';
const MILLISECONDS = 1000;
const LANES = new Map([
  ['coverage', { module: 'CoverageTestWeights.ts', table: 'COVERAGE_TEST_WEIGHTS', defaultWeight: 'DEFAULT_COVERAGE_WEIGHT' }],
  ['integration', { module: 'IntegrationTestWeights.ts', table: 'INTEGRATION_TEST_WEIGHTS', defaultWeight: 'DEFAULT_INTEGRATION_WEIGHT' }],
]);

async function measure(): Promise<void> {
  const [name = '', ...roots] = process.argv.slice(2);
  const lane = LANES.get(name);
  if (lane === undefined || roots.length === 0) {
    throw new Error('measure-test-weights: expected coverage or integration, then the directories of the blob reports');
  }
  const reports = roots.flatMap((root) => globSync(BLOB_REPORTS, { cwd: root }).map((path) => dirname(join(root, path))));
  const samples: TestFileSample[] = [];
  for (const directory of new Set(reports)) samples.push(...await samplesOf(directory));
  const weights = MeasuredTestWeights.fromSamples(samples);
  const output = join(import.meta.dirname, lane.module);
  writeFileSync(output, weights.toModule({ ...lane, command: `npm run test:weights -- ${name}` }));
  console.log(`measure-test-weights: ${String(samples.length)} samples; ${String(weights.listed.size)} files listed; `
    + `default ${String(weights.defaultWeight)} s; wrote ${lane.module}`);
}

/** The file durations in the blob reports of `directory`, as Vitest itself reads them. */
async function samplesOf(directory: string): Promise<readonly TestFileSample[]> {
  const vitest = await createVitest('test', { config: false, watch: false, reporters: [{}], coverage: { enabled: false } });
  try {
    const { testModules } = await vitest.mergeReports(directory);
    return testModules.map((module) => ({ path: repositoryPath(module), seconds: secondsOf(module) }));
  } finally {
    await vitest.close();
  }
}

/** A report names each file by its path in the test container, where the repository is at `/app`. */
function repositoryPath({ moduleId }: TestModule): string {
  const [, path] = /^\/app\/(test\/.+)$/u.exec(moduleId) ?? [];
  if (path === undefined) throw new Error(`measure-test-weights: ${moduleId} is not a test file of the container`);
  return path;
}

function secondsOf(module: TestModule): number {
  const { prepareDuration, environmentSetupDuration, setupDuration, collectDuration, duration } = module.diagnostic();
  return (prepareDuration + environmentSetupDuration + setupDuration + collectDuration + duration) / MILLISECONDS;
}

await measure();
process.exitCode = 0;
