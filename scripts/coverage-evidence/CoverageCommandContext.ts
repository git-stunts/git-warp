// SPDX-License-Identifier: Apache-2.0

import type CoverageArtifactHost from './CoverageArtifactHost.ts';
import type CoverageCommandOutput from './CoverageCommandOutput.ts';
import type GitCoverageRepository from './GitCoverageRepository.ts';

/** The capabilities that the coverage evidence commands receive from their entry script. */
export type CoverageCommandContext = {
  readonly host: CoverageArtifactHost;
  readonly repository: GitCoverageRepository;
  readonly output: CoverageCommandOutput;
  readonly errors: CoverageCommandOutput;
};
