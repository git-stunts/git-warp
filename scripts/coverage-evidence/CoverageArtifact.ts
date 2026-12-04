// SPDX-License-Identifier: Apache-2.0

/** The options of one GitHub Actions artifact. */
export type CoverageArtifactOptions = {
  readonly id: number;
  readonly name: string;
  readonly runId: number;
  /** The head SHA of the workflow run that uploaded the artifact. */
  readonly headSha: string;
  readonly expired: boolean;
};

/** One GitHub Actions artifact that may hold a CI coverage report. */
export default class CoverageArtifact {
  readonly id: number;
  readonly name: string;
  readonly runId: number;
  readonly headSha: string;
  readonly expired: boolean;

  constructor(options: CoverageArtifactOptions) {
    const { id, name, runId, headSha, expired } = options;
    if (!isIdentifier(id) || !isIdentifier(runId) || name.length === 0 || headSha.length === 0) {
      throw new Error('coverage-artifact: invalid artifact');
    }
    this.id = id;
    this.name = name;
    this.runId = runId;
    this.headSha = headSha;
    this.expired = expired;
    Object.freeze(this);
  }
}

function isIdentifier(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
