// SPDX-License-Identifier: Apache-2.0

import { FULL_SHA } from './CoverageArtifactRequest.ts';

/** The options of a pull request's current head and base commits. */
export type PullRequestHeadOptions = { readonly headSha: string; readonly baseSha: string };

/** A pull request's current head commit and the base commit that GitHub reports for it. */
export default class PullRequestHead {
  readonly headSha: string;
  readonly baseSha: string;

  constructor(options: PullRequestHeadOptions) {
    const { headSha, baseSha } = options;
    if (!FULL_SHA.test(headSha) || !FULL_SHA.test(baseSha)) {
      throw new Error('coverage-artifact: invalid pull request head');
    }
    this.headSha = headSha;
    this.baseSha = baseSha;
    Object.freeze(this);
  }
}
