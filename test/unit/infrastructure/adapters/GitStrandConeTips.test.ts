import { describe, expect, it, vi } from 'vitest';
import InvalidWriterRefNamespaceError, {
  E_INVALID_WRITER_REF_NAMESPACE,
} from '../../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import GitStrandConeTips from '../../../../src/infrastructure/adapters/GitStrandConeTips.ts';
import MintId from '../../../../src/domain/crdt/MintId.ts';
import { buildStrandWriterRef, buildStrandWritersPrefix } from '../../../../src/domain/utils/RefLayout.ts';

describe('GitStrandConeTips', () => {
  const strandId = 'b'.repeat(64);
  const braidId = 'c'.repeat(64);

  it('captures parent, pinned braid and owned strand heads without reading a patch chain', async () => {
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

  it.each([
    ['nested writer ref', `${buildStrandWritersPrefix('events', strandId)}nested/bad`, '3'.repeat(40)],
    ['foreign ref outside strand writers prefix', 'refs/warp/events/writers/alice', '3'.repeat(40)],
    ['empty tip target', buildStrandWriterRef('events', strandId, 'writer'), ''],
  ])('fails closed with E_INVALID_WRITER_REF_NAMESPACE on %s', async (_label, ref, head) => {
    const tips = new GitStrandConeTips({
      graph: 'events',
      strandId,
      history: { readRefTargets: async () => new Map([[ref, head]]) },
      readPinnedTips: async () => new Map(),
    });
    await expect(tips.tips()).rejects.toThrow(InvalidWriterRefNamespaceError);
    await expect(tips.tips()).rejects.toMatchObject({
      code: E_INVALID_WRITER_REF_NAMESPACE,
      lane: 'events',
      ref,
    });
  });
});
