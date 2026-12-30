import { describe, expect, it, vi } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import InvalidWriterRefNamespaceError, {
  E_INVALID_WRITER_REF_NAMESPACE,
} from '../../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../src/domain/errors/RecoveryBudgetError.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import GitStrandConeTips from '../../../../src/infrastructure/adapters/GitStrandConeTips.ts';
import openGitStrandReadBasis from '../../../../src/infrastructure/adapters/GitStrandReadBasis.ts';
import MintId from '../../../../src/domain/crdt/MintId.ts';
import { buildStrandWriterRef, buildStrandWritersPrefix } from '../../../../src/domain/utils/RefLayout.ts';
import StrandStorePort from '../../../../src/ports/StrandStorePort.ts';
import InMemoryConeRecordStore from '../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../helpers/MemoryConeFeed.ts';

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

    // R-32: sampleTips forwards maxEntries option to readRefTargets.
    readRefTargets.mockClear();
    const bounded = await tips.sampleTips({ maxEntries: 1 });
    expect(bounded.scannedRefs).toBe(1);
    expect(readRefTargets).toHaveBeenCalledExactlyOnceWith(buildStrandWritersPrefix('events', strandId), { maxEntries: 1 });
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

  it('meters openGitStrandReadBasis cold seed construction and supports un-metered advance and missing descriptor (#1484)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('events');
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const b1 = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const bytes = new TextEncoder().encode(JSON.stringify({
      schemaVersion: 2, strandId, name: 's1', graphName: 'events',
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', owner: null, scope: null,
      genesis: { lane: 'events', creator: 'alice', name: 's1', base: '0'.repeat(64), occurrence: 1 },
      lease: { expiresAt: null },
      baseObservation: { coordinateVersion: 'frontier/v1', frontier: { alice: a1.sha, bob: b1.sha }, frontierDigest: '0'.repeat(64), checkpointSha: null, lamportCeiling: null },
      overlay: { overlayId: MintId.strand('s1', strandId).encode(), kind: 'patch-log', headPatchSha: null, patchCount: 0, writable: true },
      materialization: { cacheAuthority: 'derived' },
      braid: { readOverlays: [] },
    }));
    const makeStore = (payload: Uint8Array | null) => new (class extends StrandStorePort {
      override async readDescriptor(): Promise<Uint8Array | null> { return payload; }
      override async readDescriptorRevision(): Promise<Uint8Array> { return bytes; }
      override async publishDescriptor(): Promise<never> { throw new Error('unused'); }
      override async listStrandIds(): Promise<string[]> { return []; }
      override async hasDescriptor(): Promise<boolean> { return payload !== null; }
      override async deleteDescriptor(): Promise<boolean> { return false; }
    })();

    const meteredBasis = openGitStrandReadBasis({
      graph: 'events', strandId, descriptors: makeStore(bytes),
      history: { readRefTargets: async () => new Map() }, store, feed, admission: ReferenceAdmissionPolicy.CURRENT,
    });
    await expect(meteredBasis.acquireCurrentObservation({ maxPatchDecodes: 1, maxRefEntriesScanned: 0 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(await meteredBasis.acquireCurrentObservation({ maxPatchDecodes: 2, maxRefEntriesScanned: 0 }))
      .not.toMatchObject({ code: expect.any(String) });

    // Un-metered advance() path (meteredFeed undefined) and missing descriptor error path.
    const freshBasis = openGitStrandReadBasis({
      graph: 'events', strandId, descriptors: makeStore(bytes),
      history: { readRefTargets: async () => new Map() }, store: new InMemoryConeRecordStore(), feed, admission: ReferenceAdmissionPolicy.CURRENT,
    });
    expect(await freshBasis.advance()).not.toMatchObject({ code: expect.any(String) });

    const missingBasis = openGitStrandReadBasis({
      graph: 'events', strandId, descriptors: makeStore(null),
      history: { readRefTargets: async () => new Map() }, store: new InMemoryConeRecordStore(), feed, admission: ReferenceAdmissionPolicy.CURRENT,
    });
    await expect(missingBasis.advance()).rejects.toMatchObject({ code: 'E_STRAND_NOT_FOUND' });
  });
});
