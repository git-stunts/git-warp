#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Prints the CI test plan as GITHUB_OUTPUT lines (`mode=full|docs`, `unit_tests=...`).
//
//   node scripts/ci/PlanCiTests.ts --event pull_request --base <sha> --head <sha>
//
// Only a pull_request event is narrowed; every other event (push, tag, merge_group,
// workflow_dispatch) runs the full plan.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import CiTestPlan, { type UnitTestSource } from './CiTestPlan.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_ROOT = 'test';
const UNIT_ROOT = 'test/unit';
const OTHER_SOURCE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx|sh|bats)$/u;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/u;
const PULL_REQUEST_EVENT = 'pull_request';
const FAILURE_EXIT_CODE = 1;

/** Reads `--name value` from argv, or null. */
function option(argv: readonly string[], name: string): string | null {
  const index = argv.indexOf(`--${name}`);
  const value = index >= 0 ? argv[index + 1] : undefined;
  return value === undefined || value.startsWith('--') ? null : value;
}

/** The paths that differ between the merge base of `base` and `head`, and `head`. */
function changedPaths(base: string, head: string): readonly string[] {
  const result = spawnSync('git', ['diff', '--name-only', '--no-renames', `${base}...${head}`], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`plan-ci-tests: git diff failed: ${result.stderr.trim()}`);
  }
  return result.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

/** Every file under `relativeDirectory` whose name matches `pattern`, repository-relative, skipping `skip`. */
function filePaths(relativeDirectory: string, pattern: RegExp, skip: readonly string[]): readonly string[] {
  return readdirSync(join(ROOT, relativeDirectory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${relativeDirectory}/${entry.name}`;
    if (entry.isDirectory()) {
      return isSkipped(path, entry.name, skip) ? [] : filePaths(path, pattern, skip);
    }
    return entry.isFile() && pattern.test(entry.name) ? [path] : [];
  });
}

function isSkipped(path: string, name: string, skip: readonly string[]): boolean {
  return name === 'node_modules' || skip.includes(path);
}

function sources(paths: readonly string[]): readonly UnitTestSource[] {
  return paths.map((path) => ({ path, text: readFileSync(join(ROOT, path), 'utf8') }));
}

/** Every unit test source under test/unit, by repository-relative path. */
function unitTestSources(): readonly UnitTestSource[] {
  return sources(filePaths(UNIT_ROOT, TEST_FILE_PATTERN, []));
}

/** Every code source under test/ outside test/unit: integration tests, helpers, BATS, fixture scripts. */
function otherTestSources(): readonly UnitTestSource[] {
  return sources(filePaths(TEST_ROOT, OTHER_SOURCE_PATTERN, [UNIT_ROOT]));
}

function plan(argv: readonly string[]): CiTestPlan {
  const event = option(argv, 'event');
  if (event !== PULL_REQUEST_EVENT) {
    return CiTestPlan.full();
  }
  const base = option(argv, 'base');
  const head = option(argv, 'head');
  if (base === null || head === null) {
    throw new Error('plan-ci-tests: a pull_request plan needs --base and --head');
  }
  return CiTestPlan.fromChangedPaths(changedPaths(base, head), unitTestSources(), otherTestSources());
}

try {
  for (const line of plan(process.argv.slice(2)).toOutputLines()) {
    process.stdout.write(`${line}\n`);
  }
} catch (error) {
  // Fail safe: an unplanned change must not skip tests.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = FAILURE_EXIT_CODE;
}
