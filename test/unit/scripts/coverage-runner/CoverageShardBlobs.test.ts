import { describe, expect, it } from 'vitest';

import CoverageShardBlobs from '../../../../scripts/coverage-runner/CoverageShardBlobs.ts';
import ShardSelection from '../../../../scripts/test-shards/ShardSelection.ts';

// Oracle: git-stunts/git-warp#1327. The merge of a sharded coverage run refuses an incomplete
// shard set: a missing blob would silently drop that shard's files and coverage.

describe('CoverageShardBlobs', () => {
  it('names the blob report of a shard', () => {
    expect(CoverageShardBlobs.fileFor(new ShardSelection(2, 4))).toBe('blob-2-4.json');
  });

  it('accepts exactly the blob reports of shards 1 to N, in any order', () => {
    expect(() => CoverageShardBlobs.verify(['blob-2-3.json', 'blob-3-3.json', 'blob-1-3.json'], 3)).not.toThrow();
  });

  it('refuses a missing shard', () => {
    expect(() => CoverageShardBlobs.verify(['blob-1-3.json', 'blob-3-3.json'], 3))
      .toThrow('coverage-shards: incomplete shard set of 3; missing [blob-2-3.json], unexpected []');
  });

  it('refuses a blob of another shard count or a foreign file', () => {
    expect(() => CoverageShardBlobs.verify(['blob-1-2.json', 'blob-2-2.json', 'blob-3-4.json'], 2))
      .toThrow('missing [], unexpected [blob-3-4.json]');
    expect(() => CoverageShardBlobs.verify([], 1)).toThrow('missing [blob-1-1.json]');
  });

  it('parses a positive shard count and refuses anything else', () => {
    expect(CoverageShardBlobs.parseCount('4')).toBe(4);
    for (const text of [undefined, '', '0', '-1', '04', '2.0', 'four']) {
      expect(() => CoverageShardBlobs.parseCount(text)).toThrow('expected a positive shard count');
    }
  });
});
