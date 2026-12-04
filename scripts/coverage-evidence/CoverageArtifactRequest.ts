// SPDX-License-Identifier: Apache-2.0

/** A full lowercase hexadecimal Git object name. An abbreviation cannot name one exact head. */
export const FULL_SHA = /^[0-9a-f]{40}$/u;

/** The options of a coverage evidence request. */
export type CoverageArtifactRequestOptions = {
  readonly head: string;
  /** When present, the head must be this pull request's current head, and the diff uses its base. */
  readonly pullRequest?: number;
};

/** A request for the CI coverage report of one exact head. */
export default class CoverageArtifactRequest {
  readonly head: string;
  readonly pullRequest: number | null;

  constructor(options: CoverageArtifactRequestOptions) {
    const { head, pullRequest } = options;
    if (!FULL_SHA.test(head)) throw new Error('coverage-artifact: head must be a full 40-character SHA');
    this.head = head;
    this.pullRequest = pullRequest === undefined ? null : validPullRequest(pullRequest);
    Object.freeze(this);
  }

  /** The artifact name that the CI coverage job gives this head's report. */
  get artifactName(): string {
    return `coverage-${this.head}`;
  }
}

function validPullRequest(pullRequest: number): number {
  if (!Number.isSafeInteger(pullRequest) || pullRequest < 1) throw new Error('coverage-artifact: invalid pull request number');
  return pullRequest;
}
