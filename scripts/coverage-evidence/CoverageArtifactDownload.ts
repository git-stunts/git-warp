// SPDX-License-Identifier: Apache-2.0

import type CoverageArtifact from './CoverageArtifact.ts';

/** The options of a downloaded coverage artifact. */
export type CoverageArtifactDownloadOptions = {
  readonly artifact: CoverageArtifact;
  readonly directory: string;
  /** The revision whose merge base with the head starts the touched-line diff: a commit SHA or `origin/main`. */
  readonly base: string;
};

/** A verified CI coverage report of one exact head, downloaded into a directory. */
export default class CoverageArtifactDownload {
  readonly artifact: CoverageArtifact;
  readonly directory: string;
  readonly base: string;

  constructor(options: CoverageArtifactDownloadOptions) {
    const { artifact, directory, base } = options;
    if (directory.length === 0 || base.length === 0) throw new Error('coverage-artifact: invalid download');
    this.artifact = artifact;
    this.directory = directory;
    this.base = base;
    Object.freeze(this);
  }
}
