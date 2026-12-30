// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { formatFailure } from '../formatFailure.ts';
import type { CoverageCommandContext } from './CoverageCommandContext.ts';
import TouchedLineComparison from './TouchedLineComparison.ts';

const USAGE = 'usage: CheckTouchedLineCoverage.ts --base <commit-or-branch> --head <commit> --report <coverage-final.json>';

/** The gate reads a report on disk, so it needs no artifact host. */
export type TouchedLineGateContext = Omit<CoverageCommandContext, 'host'>;

/**
 * The touched-line gate of the `coverage-threshold` job (#1644): prints the touched-line table
 * of the report on disk. Returns the exit code: 0 when every touched executable line and branch
 * is covered, 1 when one is not, and 1 after an error.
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
  if (table.incompleteRows.length === 0) return 0;
  errors.write('touched-line gate: an added or changed line or branch has no coverage in '
    + `${table.incompleteRows.map(({ path }) => path).join(', ')}. Add a unit test that covers it.\n`);
  return 1;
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
