// SPDX-License-Identifier: Apache-2.0

import raiseLineRatchetFromCi from './CiLineRatchet.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import type { CoverageCommandContext } from './CoverageCommandContext.ts';
import parseCoverageEvidenceArguments from './CoverageEvidenceArguments.ts';
import fetchCoverageArtifact from './FetchCoverageArtifact.ts';
import runWithScratch from './ScratchCommand.ts';

const USAGE = 'usage: npm run coverage:ratchet-from-ci -- --head <full-sha> [--pr <number>]';

/**
 * `npm run coverage:ratchet-from-ci`: raises the line threshold in `configurationPath` from the
 * CI coverage summary of the checked-out head. Returns the exit code: 0 after a raise or an
 * unchanged threshold, 1 after a refusal or an error.
 */
export default async function runRaiseRatchetFromCi(
  argv: readonly string[],
  context: CoverageCommandContext,
  configurationPath: string,
): Promise<number> {
  return await runWithScratch('coverage-ratchet-from-ci-', context.errors, async (directory) => {
    await raiseRatchet(argv, context, { configurationPath, directory });
  });
}

async function raiseRatchet(
  argv: readonly string[],
  context: CoverageCommandContext,
  paths: { readonly configurationPath: string; readonly directory: string },
): Promise<void> {
  const { host, repository, output } = context;
  const request = parseCoverageEvidenceArguments(argv, USAGE);
  if (repository.changesAgainstHead(paths.configurationPath)) {
    throw new Error(`coverage-ratchet: ${paths.configurationPath} has local changes; commit or set them aside first`);
  }
  const download = fetchCoverageArtifact(host, request, paths.directory);
  if (download instanceof CoverageArtifactRefusal) throw new Error(`coverage-ratchet: ${download.reason}`);
  const result = await raiseLineRatchetFromCi(download, { checkoutHead: repository.currentHead(), configurationPath: paths.configurationPath });
  if (result instanceof CoverageArtifactRefusal) throw new Error(`coverage-ratchet: ${result.reason}`);
  output.write(result === null
    ? `coverage-ratchet: the threshold already meets the CI measurement of ${request.head}; unchanged\n`
    : `coverage-ratchet: line ratchet raised from CI-measured ${result}% less one reporting step (run ${download.artifact.runId})\n`);
}
