// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CoverageCommandContext } from './CoverageCommandContext.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import parseCoverageEvidenceArguments from './CoverageEvidenceArguments.ts';
import fetchCoverageArtifact from './FetchCoverageArtifact.ts';
import runWithScratch from './ScratchCommand.ts';
import TouchedLineComparison from './TouchedLineComparison.ts';

const USAGE = 'usage: npm run coverage:touched -- --head <full-sha> [--pr <number>]';
const REPORT_FILE = 'coverage-final.json';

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
  const reportPath = join(directory, REPORT_FILE);
  if (!existsSync(reportPath)) throw new Error(`coverage-touched: artifact ${download.artifact.name} has no ${REPORT_FILE}`);
  const { mergeBase, table } = new TouchedLineComparison({
    repository, reportJson: readFileSync(reportPath, 'utf8'), head: request.head, base: download.base,
  });
  output.write(`Touched-line coverage of ${request.head} from CI run ${download.artifact.runId} `
    + `(artifact ${download.artifact.name}), diff from ${mergeBase}, the merge base with ${download.base}.\n\n`);
  output.write(table.toMarkdown());
}
