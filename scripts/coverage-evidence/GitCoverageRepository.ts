// SPDX-License-Identifier: Apache-2.0

import runCommand from './CommandRunner.ts';

/** The Git reads that coverage evidence needs, in the repository of the current directory. */
export default class GitCoverageRepository {
  /** The commit that HEAD names. */
  currentHead(): string {
    return runCommand('git', ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  }

  /** True when the working tree or the index changes `path` against HEAD. */
  changesAgainstHead(path: string): boolean {
    return runCommand('git', ['status', '--porcelain', '--', path]).trim().length > 0;
  }

  /** Every path that `head` tracks. */
  trackedPaths(head: string): ReadonlySet<string> {
    const listed = runCommand('git', ['ls-tree', '-r', '-z', '--name-only', `${head}^{commit}`]);
    return new Set(listed.split('\0').filter((path) => path.length > 0));
  }

  mergeBase(base: string, head: string): string {
    return runCommand('git', ['merge-base', `${base}^{commit}`, `${head}^{commit}`]).trim();
  }

  /** The zero-context diff that `TouchedLines.fromUnifiedDiff` reads, independent of local diff settings. */
  touchedLineDiff(from: string, to: string): string {
    return runCommand('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv',
      '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', from, to]);
  }
}
