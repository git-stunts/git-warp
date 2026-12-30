// SPDX-License-Identifier: Apache-2.0

import CloverReport from './CloverReport.ts';
import type GitCoverageRepository from './GitCoverageRepository.ts';
import TouchedLines from './TouchedLines.ts';
import TouchedLineTable from './TouchedLineTable.ts';

/** The inputs of one comparison. `cloverXml` is the coverage report that measured `head`. */
export type TouchedLineComparisonOptions = {
  readonly repository: GitCoverageRepository;
  readonly cloverXml: string;
  readonly head: string;
  /** The commit or branch that the change merges into; the diff starts at its merge base with `head`. */
  readonly base: string;
};

/** The touched lines of a change, from its merge base to its head, mapped onto the coverage report of the head. */
export default class TouchedLineComparison {
  readonly mergeBase: string;
  readonly table: TouchedLineTable;

  constructor(options: TouchedLineComparisonOptions) {
    const { repository, cloverXml, head, base } = options;
    const report = CloverReport.fromXml(cloverXml, repository.trackedPaths(head));
    this.mergeBase = repository.mergeBase(base, head);
    this.table = TouchedLineTable.from(TouchedLines.fromUnifiedDiff(repository.touchedLineDiff(this.mergeBase, head)), report);
    Object.freeze(this);
  }
}
