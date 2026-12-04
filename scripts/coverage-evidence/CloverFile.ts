// SPDX-License-Identifier: Apache-2.0

import type CloverLine from './CloverLine.ts';

/** One source file of a clover report: its repository-relative path and its executable lines. */
export default class CloverFile {
  readonly path: string;
  private readonly lines: ReadonlyMap<number, CloverLine>;

  constructor(path: string, lines: readonly CloverLine[]) {
    if (path.length === 0) throw new Error('clover-report: file without a path');
    const byNumber = new Map<number, CloverLine>();
    for (const line of lines) {
      if (byNumber.has(line.number)) throw new Error(`clover-report: duplicate line ${line.number} in ${path}`);
      byNumber.set(line.number, line);
    }
    this.path = path;
    this.lines = byNumber;
    Object.freeze(this);
  }

  /** The executable line at `number`, or null when the line is not executable. */
  lineAt(number: number): CloverLine | null {
    return this.lines.get(number) ?? null;
  }

  /** Every executable line number, ascending. */
  executableLineNumbers(): readonly number[] {
    return [...this.lines.keys()].sort((left, right) => left - right);
  }
}
