// SPDX-License-Identifier: Apache-2.0

import CoverageReport from './CoverageReport.ts';
import type GitCoverageRepository from './GitCoverageRepository.ts';
import SourceCode from './SourceCode.ts';
import TouchedLines from './TouchedLines.ts';
import TouchedLineTable from './TouchedLineTable.ts';

/** The inputs of one comparison. `reportJson` is the `coverage-final.json` that measured `head`. */
export type TouchedLineComparisonOptions = {
  readonly repository: GitCoverageRepository;
  readonly reportJson: string;
  readonly head: string;
  /** The commit or branch that the change merges into; the diff starts at its merge base with `head`. */
  readonly base: string;
};

/** The touched lines of a change, from its merge base to its head, mapped onto the coverage report of the head. */
export default class TouchedLineComparison {
  readonly mergeBase: string;
  readonly table: TouchedLineTable;

  constructor(options: TouchedLineComparisonOptions) {
    const { repository, reportJson, head, base } = options;
    const report = CoverageReport.fromJson(reportJson, repository.trackedPaths(head));
    this.mergeBase = repository.mergeBase(base, head);
    const touched = TouchedLines.fromUnifiedDiff(repository.touchedLineDiff(this.mergeBase, head));
    this.table = TouchedLineTable.from(touched, report, (path) => new SourceCode(path, repository.fileAt(head, path)));
    Object.freeze(this);
  }
}
