// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { formatFailure } from '../formatFailure.ts';
import type { CoverageCommandContext } from './CoverageCommandContext.ts';
import TouchedLineComparison from './TouchedLineComparison.ts';
import { type default as TouchedLineTable, UNDERCOUNT_REMEDY } from './TouchedLineTable.ts';

const USAGE = 'usage: CheckTouchedLineCoverage.ts --base <commit-or-branch> --head <commit> --report <coverage-final.json>';

/** The gate reads a report on disk, so it needs no artifact host. */
export type TouchedLineGateContext = Omit<CoverageCommandContext, 'host'>;

/**
 * The touched-line gate of the `coverage-threshold` job (#1644): prints the touched-line table
 * of the report on disk. Returns the exit code: 0 when every touched executable line and branch
 * is covered, 1 when one is not or when the report misses a file that it must have, and 1 after an error.
 */
export default function runTouchedLineGate(argv: readonly string[], context: TouchedLineGateContext): number {
  try {
    return gate(argv, context);
  } catch (error) {
    context.errors.write(`${formatFailure(error)}\n`);
    return 1;
  }
}

function gate(argv: readonly string[], { repository, output, errors }: TouchedLineGateContext): number {
  const { base, head, report } = gateArguments(argv);
  const { mergeBase, table } = new TouchedLineComparison({ repository, reportJson: readFileSync(report, 'utf8'), head, base });
  output.write(`Touched-line coverage of ${head}, diff from ${mergeBase}, the merge base with ${base}.\n\n`);
  output.write(table.toMarkdown());
  const failures = failuresOf(table);
  for (const failure of failures) errors.write(`touched-line gate: ${failure}\n`);
  return failures.length === 0 ? 0 : 1;
}

function failuresOf({ incompleteRows, missing }: TouchedLineTable): readonly string[] {
  const uncovered = incompleteRows.map(({ path }) => path);
  const undercounted = incompleteRows.flatMap(({ path, undercountedLines }) => undercountedLines.map((line) => `${path}:${line}`));
  return [
    ...(uncovered.length === 0 ? [] : [`an added or changed line or branch has no coverage in ${uncovered.join(', ')}. `
      + `Add a unit test that covers it. If a test runs it already: ${UNDERCOUNT_REMEDY}`]),
    ...(undercounted.length === 0 ? [] : [`a missing else has a count below zero at ${undercounted.join(', ')}. ${UNDERCOUNT_REMEDY}`]),
    ...(missing.length === 0 ? [] : [`the report has no ${missing.join(', ')}, which the coverage run measures. `
      + 'Remove a comment that makes the coverage run ignore the file.']),
  ];
}

function gateArguments(argv: readonly string[]): { readonly base: string; readonly head: string; readonly report: string } {
  const { base, head, report } = parseArgs({
    args: [...argv],
    options: { base: { type: 'string' }, head: { type: 'string' }, report: { type: 'string' } },
  }).values;
  // An empty commit name would mean HEAD to Git, and the gate would compare a commit with itself.
  if (!base || !head || !report) throw new Error(USAGE);
  return { base, head, report };
}
