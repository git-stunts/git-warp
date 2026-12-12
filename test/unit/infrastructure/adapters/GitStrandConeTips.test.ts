import { expect, it, vi } from 'vitest';
import GitStrandConeTips from '../../../../src/infrastructure/adapters/GitStrandConeTips.ts';
import MintId from '../../../../src/domain/crdt/MintId.ts';
import { buildStrandWriterRef, buildStrandWritersPrefix } from '../../../../src/domain/utils/RefLayout.ts';

it('captures parent, pinned braid and owned strand heads without reading a patch chain', async () => {
  const strandId = 'b'.repeat(64);
  const braidId = 'c'.repeat(64);
  const pinned = MintId.strand('writer', braidId).encode();
  const own = MintId.strand('writer', strandId).encode();
  const frontier = new Map([['writer', '1'.repeat(40)]]);
  const readRefTargets = vi.fn(async () => new Map([[buildStrandWriterRef('events', strandId, 'writer'), '3'.repeat(40)]]));
  const tips = new GitStrandConeTips({
    graph: 'events', strandId, history: { readRefTargets },
    readPinnedTips: async () => new Map([...frontier, [pinned, '2'.repeat(40)]]),
  });
  expect(await tips.tips()).toEqual(new Map([...frontier, [pinned, '2'.repeat(40)], [own, '3'.repeat(40)]]));
  expect(readRefTargets).toHaveBeenCalledExactlyOnceWith(buildStrandWritersPrefix('events', strandId));
});
