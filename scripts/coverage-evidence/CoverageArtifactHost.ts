// SPDX-License-Identifier: Apache-2.0

import type CoverageArtifact from './CoverageArtifact.ts';
import type PullRequestHead from './PullRequestHead.ts';

/** The GitHub capabilities that coverage evidence needs. `GhCoverageArtifactHost` adapts the `gh` CLI. */
export default interface CoverageArtifactHost {
  /** Every artifact of this repository with exactly this name, expired or not. */
  listArtifacts(name: string): readonly CoverageArtifact[];
  /** The conclusion of the latest attempt of job `job` in run `runId`, or null while it has none. */
  jobConclusion(runId: number, job: string): string | null;
  pullRequestHead(pullRequest: number): PullRequestHead;
  /** Extracts the artifact's files into `directory`. */
  download(artifact: CoverageArtifact, directory: string): void;
}
