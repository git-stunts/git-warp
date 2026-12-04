// SPDX-License-Identifier: Apache-2.0

import { FULL_SHA } from './CoverageArtifactRequest.ts';

/** The options of a pull request's current head. */
export type PullRequestHeadOptions = { readonly headSha: string; readonly baseRef: string };

/** A pull request's current head commit and the branch that it merges into. */
export default class PullRequestHead {
  readonly headSha: string;
  readonly baseRef: string;

  constructor(options: PullRequestHeadOptions) {
    const { headSha, baseRef } = options;
    if (!FULL_SHA.test(headSha) || baseRef.length === 0 || baseRef.startsWith('-')) {
      throw new Error('coverage-artifact: invalid pull request head');
    }
    this.headSha = headSha;
    this.baseRef = baseRef;
    Object.freeze(this);
  }
}
