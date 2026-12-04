// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import CloverReport from './CloverReport.ts';
import type { CoverageCommandContext } from './CoverageCommandContext.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import parseCoverageEvidenceArguments from './CoverageEvidenceArguments.ts';
import fetchCoverageArtifact from './FetchCoverageArtifact.ts';
import runWithScratch from './ScratchCommand.ts';
import TouchedLines from './TouchedLines.ts';
import TouchedLineTable from './TouchedLineTable.ts';

const USAGE = 'usage: npm run coverage:touched -- --head <full-sha> [--pr <number>]';
const CLOVER_FILE = 'clover.xml';

/**
 * `npm run coverage:touched`: prints the touched-line coverage table of one head from its CI
 * coverage artifact. Returns the exit code: 0 after the table, 1 after a refusal or an error.
 */
export default async function runTouchedLineCoverage(argv: readonly string[], context: CoverageCommandContext): Promise<number> {
  return await runWithScratch('touched-line-coverage-', context.errors, (directory) => {
    printTouchedLineCoverage(argv, context, directory);
  });
}

function printTouchedLineCoverage(argv: readonly string[], context: CoverageCommandContext, directory: string): void {
  const { host, repository, output } = context;
  const request = parseCoverageEvidenceArguments(argv, USAGE);
  const download = fetchCoverageArtifact(host, request, directory);
  if (download instanceof CoverageArtifactRefusal) throw new Error(`coverage-touched: ${download.reason}`);
  const cloverPath = join(directory, CLOVER_FILE);
  if (!existsSync(cloverPath)) throw new Error(`coverage-touched: artifact ${download.artifact.name} has no ${CLOVER_FILE}`);
  const report = CloverReport.fromXml(readFileSync(cloverPath, 'utf8'), repository.trackedPaths(request.head));
  const mergeBase = repository.mergeBase(download.base, request.head);
  const touched = TouchedLines.fromUnifiedDiff(repository.touchedLineDiff(mergeBase, request.head));
  output.write(`Touched-line coverage of ${request.head} from CI run ${download.artifact.runId} `
    + `(artifact ${download.artifact.name}), diff from ${mergeBase}, the merge base with ${download.base}.\n\n`);
  output.write(TouchedLineTable.from(touched, report).toMarkdown());
}
