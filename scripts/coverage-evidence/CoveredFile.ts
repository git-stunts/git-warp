// SPDX-License-Identifier: Apache-2.0

import CoveredLine from './CoveredLine.ts';
import type { CodeToken } from './SourceCode.ts';
import type SourceRange from './SourceRange.ts';

export type CoveredStatement = { readonly range: SourceRange; readonly hits: number };
/**
 * One arm of a branch. `range` is null for an arm without code of its own, such as a missing `else`.
 * Only such an arm can have `hits` below zero; it counts as not run.
 */
export type CoveredArm = { readonly range: SourceRange | null; readonly hits: number };
export type CoveredBranch = { readonly type: string; readonly range: SourceRange; readonly arms: readonly CoveredArm[] };

/**
 * Istanbul gives the first arm of an `if` the range of the whole statement, so the ranges do not
 * tell its condition from its body. The statements inside its arms have their own hit counts.
 */
const IF = 'if';

/** One source file of a coverage report: its repository-relative path, statements and branches. */
export default class CoveredFile {
  readonly path: string;
  private readonly statements: readonly CoveredStatement[];
  private readonly branches: readonly CoveredBranch[];

  constructor(path: string, statements: readonly CoveredStatement[], branches: readonly CoveredBranch[]) {
    if (path.length === 0) throw new Error('coverage-report: file without a path');
    this.path = path;
    this.statements = Object.freeze([...statements]);
    this.branches = Object.freeze([...branches]);
    Object.freeze(this);
  }

  /**
   * The coverage of line `number` with the code `tokens`, or null when nothing on it runs.
   *
   * The innermost statement of each token decides whether the line ran, also when the statement
   * starts on an earlier line. A token also counts the arm that it is in, or every arm when it
   * is in the test of a branch. A branch that starts on the line counts every arm.
   */
  lineAt(number: number, tokens: readonly CodeToken[]): CoveredLine | null {
    const placed = tokens.map((token) => ({ token, statement: innermost(this.statements.filter(({ range }) => range.holds(token.position))) }));
    const hits = placed.flatMap(({ statement }) => (statement === null ? [] : [statement.hits]));
    const arms = new Set(this.branches.flatMap((branch) => (branch.range.start.line === number
      ? branch.arms
      : placed.flatMap(({ token, statement }) => armsOf(branch, token, statement)))));
    return hits.length + arms.size === 0 ? null : lineOf(number, hits, [...arms]);
  }
}

function lineOf(number: number, hits: readonly number[], arms: readonly CoveredArm[]): CoveredLine {
  return new CoveredLine({
    number,
    // Code outside every statement, such as a default argument, is decided by its arms alone.
    hits: hits.length === 0 ? Math.max(...arms.map((arm) => arm.hits)) : Math.min(...hits),
    coveredBranches: arms.filter((arm) => arm.hits > 0).length,
    totalBranches: arms.length,
    undercounted: arms.some((arm) => arm.hits < 0),
  });
}

/** The arms of `branch` that `token` counts; `statement` is the innermost statement of the token. */
function armsOf(branch: CoveredBranch, token: CodeToken, statement: CoveredStatement | null): readonly CoveredArm[] {
  if (branch.type === IF) return token.decisions.some((start) => branch.range.startsAt(start)) ? branch.arms : [];
  return branch.range.holds(token.position) && !isAround(branch, statement) ? armsAt(branch, token) : [];
}

/** The arms that hold `token`, or every arm when it is in the test of `branch`. */
function armsAt(branch: CoveredBranch, token: CodeToken): readonly CoveredArm[] {
  const own = branch.arms.filter(({ range }) => range?.holds(token.position) === true);
  return own.length === 0 ? branch.arms : own;
}

/** A branch around the innermost statement does not decide the token: the statement does. */
function isAround(branch: CoveredBranch, statement: CoveredStatement | null): boolean {
  return statement !== null && !statement.range.encloses(branch.range);
}

function innermost(statements: readonly CoveredStatement[]): CoveredStatement | null {
  return statements.reduce<CoveredStatement | null>((inner, next) => (inner === null || inner.range.encloses(next.range) ? next : inner), null);
}
