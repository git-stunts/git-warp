// SPDX-License-Identifier: Apache-2.0

import type ShardSelection from '../test-shards/ShardSelection.ts';

/** The directory, relative to the repository root, that holds the Vitest blob report of each coverage shard. */
export const COVERAGE_SHARD_DIRECTORY = 'coverage-shards';

/**
 * The blob reports of a sharded coverage run: shard `k` of `N` writes `blob-k-N.json`.
 *
 * The merge reads a directory only when it holds exactly the reports of shards 1 to `N`
 * of one `N`-shard run. A missing report would drop that shard's files and coverage from
 * the merged report, and a foreign file would add some, so both refuse.
 */
export default class CoverageShardBlobs {
  /** The file name of the blob report of `selection`. */
  static fileFor(selection: ShardSelection): string {
    return CoverageShardBlobs.blobName(selection.index, selection.count);
  }

  /** The shard count of a merge, from its command argument, or a refusal. */
  static parseCount(text: string | undefined): number {
    if (text === undefined || !/^[1-9]\d*$/u.test(text)) {
      throw new Error(`coverage-shards: expected a positive shard count, received ${text ?? 'nothing'}`);
    }
    return Number(text);
  }

  /** Refuses unless `names` are exactly the blob reports of shards 1 to `count`. */
  static verify(names: readonly string[], count: number): void {
    const expected = Array.from({ length: count }, (_, index) => CoverageShardBlobs.blobName(index + 1, count));
    const present = new Set(names);
    const missing = expected.filter((name) => !present.has(name));
    const foreign = names.filter((name) => !expected.includes(name));
    if (missing.length > 0 || foreign.length > 0) {
      throw new Error(`coverage-shards: incomplete shard set of ${String(count)}; missing [${missing.join(', ')}], `
        + `unexpected [${foreign.join(', ')}]`);
    }
  }

  private static blobName(index: number, count: number): string {
    return `blob-${String(index)}-${String(count)}.json`;
  }
}
