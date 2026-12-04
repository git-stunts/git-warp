// SPDX-License-Identifier: Apache-2.0

/** A text stream that a coverage evidence command writes to: standard output or standard error. */
export default interface CoverageCommandOutput {
  write(text: string): boolean;
}
