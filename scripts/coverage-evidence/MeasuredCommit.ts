// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type CoverageArtifactDownload from './CoverageArtifactDownload.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';

/** The artifact file in which the coverage-threshold job records `git rev-parse HEAD` of its checkout. */
export const MEASURED_COMMIT_FILE = 'measured-commit.txt';

/**
 * Returns `download` when its artifact records that CI measured exactly the artifact's head,
 * or a refusal. The run's head SHA alone does not prove this: a pull_request run checks out
 * `refs/pull/N/merge` unless the job checks out the head.
 */
export default function verifyMeasuredCommit(download: CoverageArtifactDownload): CoverageArtifactDownload | CoverageArtifactRefusal {
  const { name, headSha } = download.artifact;
  const path = join(download.directory, MEASURED_COMMIT_FILE);
  if (!existsSync(path)) {
    return new CoverageArtifactRefusal(`coverage artifact ${name} has no ${MEASURED_COMMIT_FILE}, so it cannot show which `
      + 'commit CI measured. Rerun all CI jobs for this head to regenerate the report.');
  }
  const measured = readFileSync(path, 'utf8').trim();
  if (measured !== headSha) return new CoverageArtifactRefusal(`coverage artifact ${name} measured commit ${measured}, not ${headSha}`);
  return download;
}
