// SPDX-License-Identifier: Apache-2.0

/** A position in a source file: a 1-based line and a 0-based column, as Istanbul writes them. */
export type SourcePosition = { readonly line: number; readonly column: number };

/** A range of a source file, from `start` up to, and not including, `end`. */
export default class SourceRange {
  readonly start: SourcePosition;
  readonly end: SourcePosition;

  constructor(start: SourcePosition, end: SourcePosition) {
    this.start = Object.freeze({ ...start });
    this.end = Object.freeze({ ...end });
    Object.freeze(this);
  }

  holds(position: SourcePosition): boolean {
    return compare(this.start, position) <= 0 && compare(position, this.end) < 0;
  }

  /** True when `other` is inside this range, or equal to it. */
  encloses(other: SourceRange): boolean {
    return compare(this.start, other.start) <= 0 && compare(other.end, this.end) <= 0;
  }

  startsAt(position: SourcePosition): boolean {
    return compare(this.start, position) === 0;
  }
}

function compare(left: SourcePosition, right: SourcePosition): number {
  if (left.line !== right.line) return left.line - right.line;
  // Two open line ends are equal; their difference is not a number.
  return left.column === right.column ? 0 : left.column - right.column;
}
