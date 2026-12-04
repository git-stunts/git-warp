// SPDX-License-Identifier: Apache-2.0

/** The expected failure of a coverage evidence request: no usable report for the exact head. */
export default class CoverageArtifactRefusal {
  readonly reason: string;

  constructor(reason: string) {
    if (reason.length === 0) throw new Error('coverage-artifact: refusal without a reason');
    this.reason = reason;
    Object.freeze(this);
  }
}
