import { expect, it, vi } from 'vitest';
import { buildStrandRef, buildStrandWriterRef } from '../../../../src/domain/utils/RefLayout.ts';
import MintId from '../../../../src/domain/crdt/MintId.ts';
import captureGitStrandTraversal from '../../../../src/infrastructure/adapters/captureGitStrandTraversal.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';

it('resolves the captured descriptor and writer heads after both live refs move', async () => {
  const graph = 'events';
  const strandId = 'b'.repeat(64);
  const descriptorRef = buildStrandRef(graph, strandId);
  const writerRef = buildStrandWriterRef(graph, strandId, 'alice');
  const revision = '1'.repeat(40);
  const head = '2'.repeat(40);
  const parent = '3'.repeat(40);
  const refs = new Map([[descriptorRef, revision], [writerRef, head]]);
  const overlayId = MintId.strand('alice', strandId).encode();
  const descriptor = {
    schemaVersion: 2, strandId, graphName: graph, name: 'review', owner: null, scope: null,
    createdAt: '2026-01-01', updatedAt: '2026-01-01', lease: { expiresAt: null },
    genesis: { lane: graph, creator: 'alice', occurrence: 1, name: 'review', base: parent },
    baseObservation: { coordinateVersion: 'v1', frontier: { alice: parent }, frontierDigest: parent, lamportCeiling: null },
    overlay: { overlayId, kind: 'patch-log', headPatchSha: null, patchCount: 0 },
    materialization: { cacheAuthority: 'derived' },
  };
  const readRevision = vi.fn(async (id: string) => {
    expect(id).toBe(revision);
    return new TextEncoder().encode(JSON.stringify(descriptor));
  });
  const capture = await captureGitStrandTraversal({
    graph, strandId, readRevision, crypto: new NodeCryptoAdapter(),
    history: { readRef: async () => null, readRefTargets: async () => refs },
  });
  expect(readRevision).not.toHaveBeenCalled();
  refs.set(descriptorRef, '4'.repeat(40));
  refs.set(writerRef, '5'.repeat(40));
  const resolved = await capture.resolve();
  expect(readRevision).toHaveBeenCalledOnce();
  expect(resolved.writerTips()).toEqual(new Map([['alice', parent], [overlayId, head]]));
});
