// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { applyLineRatchet } from '../coverage-runner/ApplyLineRatchet.ts';
import type CoverageArtifactDownload from './CoverageArtifactDownload.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';

/** The options of a ratchet raise from a CI coverage summary. */
export type CiLineRatchetOptions = {
  /** The commit that the checkout is at; it must be the head that CI measured. */
  readonly checkoutHead: string;
  readonly configurationPath: string;
};

export const COVERAGE_SUMMARY_FILE = 'coverage-summary.json';

/**
 * Raises the line threshold from the `coverage-summary.json` of a verified CI coverage
 * artifact, with the rule of a local ratchet run.
 *
 * `fetchCoverageArtifact` already refused a report unless the coverage job of the exact
 * head succeeded, and that job fails unless every selected test file completed. This step
 * also refuses a checkout at another commit, because the threshold belongs to the measured head.
 * Returns the measured percentage when it raised the threshold, or null when the threshold
 * already meets the candidate.
 */
export default async function raiseLineRatchetFromCi(
  download: CoverageArtifactDownload,
  options: CiLineRatchetOptions,
): Promise<number | null | CoverageArtifactRefusal> {
  const measured = download.artifact.headSha;
  if (options.checkoutHead !== measured) {
    return new CoverageArtifactRefusal(`the checkout is at ${options.checkoutHead}, but CI measured ${measured}`);
  }
  const baseline = readFileSync(options.configurationPath, 'utf8');
  return await applyLineRatchet(options.configurationPath, baseline, join(download.directory, COVERAGE_SUMMARY_FILE));
}
