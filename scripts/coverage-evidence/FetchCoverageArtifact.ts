// SPDX-License-Identifier: Apache-2.0

import type CoverageArtifact from './CoverageArtifact.ts';
import CoverageArtifactDownload from './CoverageArtifactDownload.ts';
import type CoverageArtifactHost from './CoverageArtifactHost.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import type CoverageArtifactRequest from './CoverageArtifactRequest.ts';

/** The `.github/workflows/ci.yml` job that measures coverage and uploads the artifact. */
export const COVERAGE_JOB = 'coverage-threshold';
const DEFAULT_BASE = 'origin/main';
const SUCCESS = 'success';

/**
 * Downloads the CI coverage report of exactly `request.head` into `directory`.
 *
 * It refuses, and never falls back to another head's report, when the pull request head is
 * another commit, when no unexpired artifact has the head's name, when the artifact's run
 * measured another commit, or when the coverage job of that run did not succeed: a failed
 * or cancelled run can leave a partial report.
 */
export default function fetchCoverageArtifact(
  host: CoverageArtifactHost,
  request: CoverageArtifactRequest,
  directory: string,
): CoverageArtifactDownload | CoverageArtifactRefusal {
  const base = baseOf(host, request);
  if (base instanceof CoverageArtifactRefusal) return base;
  const artifact = selectArtifact(host.listArtifacts(request.artifactName), request);
  if (artifact instanceof CoverageArtifactRefusal) return artifact;
  const conclusion = host.jobConclusion(artifact.runId, COVERAGE_JOB);
  if (conclusion !== SUCCESS) {
    return new CoverageArtifactRefusal(`${COVERAGE_JOB} in run ${artifact.runId} concluded ${conclusion ?? 'nothing yet'}; `
      + 'its report is not usable evidence. Rerun the job on this head.');
  }
  host.download(artifact, directory);
  return new CoverageArtifactDownload({ artifact, directory, base });
}

function baseOf(host: CoverageArtifactHost, request: CoverageArtifactRequest): string | CoverageArtifactRefusal {
  if (request.pullRequest === null) return DEFAULT_BASE;
  const pullRequest = host.pullRequestHead(request.pullRequest);
  if (pullRequest.headSha !== request.head) {
    return new CoverageArtifactRefusal(`pull request #${request.pullRequest} head is ${pullRequest.headSha}, not ${request.head}`);
  }
  return `origin/${pullRequest.baseRef}`;
}

/** The newest unexpired artifact with the head's name; a rerun of the same head uploads a newer one. */
function selectArtifact(listed: readonly CoverageArtifact[], request: CoverageArtifactRequest): CoverageArtifact | CoverageArtifactRefusal {
  const [newest] = listed
    .filter((artifact) => artifact.name === request.artifactName && !artifact.expired)
    .sort((left, right) => right.id - left.id);
  if (newest === undefined) {
    return new CoverageArtifactRefusal(`no coverage artifact ${request.artifactName}: CI has not uploaded a report for `
      + 'this head, or it expired. Push the head and wait for coverage-threshold, or rerun it.');
  }
  if (newest.headSha !== request.head) {
    return new CoverageArtifactRefusal(`coverage artifact ${newest.name} belongs to run ${newest.runId} for ${newest.headSha}, not ${request.head}`);
  }
  return newest;
}
