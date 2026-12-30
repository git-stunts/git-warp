// SPDX-License-Identifier: Apache-2.0

import type CommandRunner from './CommandRunner.ts';

/** The Git reads that coverage evidence needs, in the repository of the current directory. */
export default class GitCoverageRepository {
  private readonly commands: CommandRunner;

  constructor(commands: CommandRunner) {
    this.commands = commands;
    Object.freeze(this);
  }

  /** The commit that HEAD names. */
  currentHead(): string {
    return this.git(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  }

  /** True when the working tree or the index changes `path` against HEAD. */
  changesAgainstHead(path: string): boolean {
    return this.git(['status', '--porcelain', '--', path]).trim().length > 0;
  }

  /** Every path that `head` tracks. */
  trackedPaths(head: string): ReadonlySet<string> {
    const listed = this.git(['ls-tree', '-r', '-z', '--name-only', `${head}^{commit}`]);
    return new Set(listed.split('\0').filter((path) => path.length > 0));
  }

  /** The text of the tracked `path` at `head`. */
  fileAt(head: string, path: string): string {
    return this.git(['cat-file', 'blob', `${head}:${path}`]);
  }

  mergeBase(base: string, head: string): string {
    return this.git(['merge-base', `${base}^{commit}`, `${head}^{commit}`]).trim();
  }

  /** The zero-context diff that `TouchedLines.fromUnifiedDiff` reads, independent of local diff settings. */
  touchedLineDiff(from: string, to: string): string {
    return this.git(['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv',
      '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', from, to]);
  }

  private git(args: readonly string[]): string {
    return this.commands.text('git', args);
  }
}
