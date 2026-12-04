#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Prints the touched-line coverage table of one head from its CI coverage artifact (#1297).
//
//   npm run coverage:touched -- --head <full-sha> [--pr <number>]
//
// It reads `coverage-<head>` from the coverage-threshold job of `.github/workflows/ci.yml`,
// maps `git diff -U0 $(git merge-base <base> <head>) <head>` onto its clover.xml, and
// refuses when no report of exactly that head exists. The head must be fetched locally.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import CloverReport from './CloverReport.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import parseCoverageEvidenceArguments from './CoverageEvidenceArguments.ts';
import fetchCoverageArtifact from './FetchCoverageArtifact.ts';
import GhCoverageArtifactHost from './GhCoverageArtifactHost.ts';
import GitCoverageRepository from './GitCoverageRepository.ts';
import TouchedLines from './TouchedLines.ts';
import TouchedLineTable from './TouchedLineTable.ts';

const USAGE = 'usage: npm run coverage:touched -- --head <full-sha> [--pr <number>]';
const CLOVER_FILE = 'clover.xml';

function printTouchedLineCoverage(directory: string): void {
  const request = parseCoverageEvidenceArguments(process.argv.slice(2), USAGE);
  const download = fetchCoverageArtifact(new GhCoverageArtifactHost(), request, directory);
  if (download instanceof CoverageArtifactRefusal) throw new Error(`coverage-touched: ${download.reason}`);
  const cloverPath = join(directory, CLOVER_FILE);
  if (!existsSync(cloverPath)) throw new Error(`coverage-touched: artifact ${download.artifact.name} has no ${CLOVER_FILE}`);
  const repository = new GitCoverageRepository();
  const report = CloverReport.fromXml(readFileSync(cloverPath, 'utf8'), repository.trackedPaths(request.head));
  const mergeBase = repository.mergeBase(download.base, request.head);
  const touched = TouchedLines.fromUnifiedDiff(repository.touchedLineDiff(mergeBase, request.head));
  process.stdout.write(`Touched-line coverage of ${request.head} from CI run ${download.artifact.runId} `
    + `(artifact ${download.artifact.name}), diff from ${mergeBase}, the merge base with ${download.base}.\n\n`);
  process.stdout.write(TouchedLineTable.from(touched, report).toMarkdown());
}

const scratch = mkdtempSync(join(tmpdir(), 'touched-line-coverage-'));
try {
  printTouchedLineCoverage(scratch);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
