// SPDX-License-Identifier: Apache-2.0

import type CoverageArtifact from './CoverageArtifact.ts';
import CoverageArtifactDownload from './CoverageArtifactDownload.ts';
import type CoverageArtifactHost from './CoverageArtifactHost.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import type CoverageArtifactRequest from './CoverageArtifactRequest.ts';
import verifyMeasuredCommit from './MeasuredCommit.ts';

/** The `.github/workflows/ci.yml` job that measures coverage and uploads the artifact. */
export const COVERAGE_JOB = 'coverage-threshold';
const DEFAULT_BASE = 'origin/main';
const SUCCESS = 'success';

/**
 * Downloads the CI coverage report of exactly `request.head` into `directory`.
 *
 * It refuses, and never falls back to another head's report, when the pull request head is
 * another commit, when no unexpired artifact has the head's name, when the artifact's run
 * measured another commit, when the coverage job of that run did not succeed (a failed or
 * cancelled run can leave a partial report), or when the artifact does not record that the
 * job measured exactly the head. The download uses the ID of the artifact that it verified.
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
  const unusable = jobRefusal(host.jobConclusion(artifact.runId, COVERAGE_JOB), artifact.runId);
  if (unusable !== null) return unusable;
  host.download(artifact, directory);
  return verifyMeasuredCommit(new CoverageArtifactDownload({ artifact, directory, base }));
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
      + 'this head, or it expired. Push the head and wait for coverage-threshold, or rerun all CI jobs for this head '
      + 'if the shard artifacts expired.');
  }
  if (newest.headSha !== request.head) {
    return new CoverageArtifactRefusal(`coverage artifact ${newest.name} belongs to run ${newest.runId} for ${newest.headSha}, not ${request.head}`);
  }
  return newest;
}

/** Null when the job succeeded; otherwise a refusal that says whether to wait, fix, or rerun. */
function jobRefusal(conclusion: string | null, runId: number): CoverageArtifactRefusal | null {
  if (conclusion === SUCCESS) return null;
  if (conclusion === null) {
    return new CoverageArtifactRefusal(`${COVERAGE_JOB} in run ${runId} has not concluded; wait for it to finish, then run the command again.`);
  }
  return new CoverageArtifactRefusal(`${COVERAGE_JOB} in run ${runId} concluded ${conclusion}; its report is not usable evidence. `
    + 'Fix the failure (a coverage threshold failure included) and push a new head. If the failure was flaky, '
    + 'rerun failed jobs while their shard inputs are available, or rerun all CI jobs if shard artifacts expired.');
}
