import { expect, it, vi } from 'vitest';
import { buildStrandRef, buildStrandWriterRef } from '../../../../src/domain/utils/RefLayout.ts';
import MintId from '../../../../src/domain/crdt/MintId.ts';
import captureGitStrandTraversal from '../../../../src/infrastructure/adapters/captureGitStrandTraversal.ts';
import { pinnedStrandTips, readStrandBasisDescriptor } from '../../../../src/infrastructure/adapters/GitStrandReadBasis.ts';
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
  const descriptor = strandDescriptor(graph, strandId, parent, overlayId);
  const readDescriptorRevision = vi.fn(async () => {
    return new TextEncoder().encode(JSON.stringify(descriptor));
  });
  const openCone = vi.fn(async () => ({ descriptors: { readDescriptorRevision } }));
  const capture = await captureGitStrandTraversal({
    graph, strandId, openCone, crypto: new NodeCryptoAdapter(),
    history: { readRef: async () => null, readRefTargets: async () => refs },
  });
  expect(openCone).not.toHaveBeenCalled();
  refs.set(descriptorRef, '4'.repeat(40));
  refs.set(writerRef, '5'.repeat(40));
  const resolved = await capture.resolve();
  expect(readDescriptorRevision).toHaveBeenCalledExactlyOnceWith(graph, strandId, revision);
  expect(resolved.writerTips()).toEqual(new Map([['alice', parent], [overlayId, head]]));
});

function strandDescriptor(graph: string, strandId: string, parent: string, overlayId: string) {
  return {
    schemaVersion: 2, strandId, graphName: graph, name: 'review', owner: null, scope: null,
    createdAt: '2026-01-01', updatedAt: '2026-01-01', lease: { expiresAt: null },
    genesis: { lane: graph, creator: 'alice', occurrence: 1, name: 'review', base: parent },
    baseObservation: { coordinateVersion: 'v1', frontier: { alice: parent }, frontierDigest: parent, lamportCeiling: null },
    overlay: { overlayId, kind: 'patch-log', headPatchSha: null, patchCount: 0 },
    materialization: { cacheAuthority: 'derived' },
  };
}

it('selects the nonempty braid pin and rejects a pin that names another strand', () => {
  const graph = 'events';
  const id = 'b'.repeat(64);
  const braidId = 'c'.repeat(64);
  const head = '2'.repeat(40);
  const parent = '3'.repeat(40);
  const descriptor = strandDescriptor(graph, id, parent, MintId.strand('alice', id).encode());
  const overlay = { strandId: braidId, overlayId: MintId.strand('bob', braidId).encode(), kind: 'patch-log', headPatchSha: head, patchCount: 1 };
  const empty = { ...overlay, overlayId: MintId.strand('carol', braidId).encode(), headPatchSha: null, patchCount: 0 };
  const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
  const bytes = encode({ ...descriptor, braid: { readOverlays: [empty, overlay] } });
  expect(pinnedStrandTips(readStrandBasisDescriptor(bytes, graph, id))).toEqual(new Map([['alice', parent], [overlay.overlayId, head]]));
  const otherBraidId = 'd'.repeat(64);
  const corrupt = encode({ ...descriptor, braid: { readOverlays: [{ ...overlay, strandId: otherBraidId }] } });
  expect(() => pinnedStrandTips(readStrandBasisDescriptor(corrupt, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT', message: 'The braid pin names another strand' }));
  expect(() => readStrandBasisDescriptor(bytes, graph, braidId)).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT' }));
  const clipped = encode({ ...descriptor, baseObservation: { ...descriptor.baseObservation, lamportCeiling: 1 } });
  expect(() => readStrandBasisDescriptor(clipped, graph, id)).toThrow(expect.objectContaining({ code: 'E_STRAND_CONE_CEILING' }));
});

it('rejects self-braids, malformed braid headPatchSha values, and invalid base frontier entries', () => {
  const graph = 'events';
  const id = 'b'.repeat(64);
  const braidId = 'c'.repeat(64);
  const parent = '3'.repeat(40);
  const sha256Head = 'a'.repeat(64);
  const descriptor = strandDescriptor(graph, id, parent, MintId.strand('alice', id).encode());
  const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
  const validOverlay = { strandId: braidId, overlayId: MintId.strand('bob', braidId).encode(), kind: 'patch-log', headPatchSha: sha256Head, patchCount: 1 };
  expect(pinnedStrandTips(readStrandBasisDescriptor(encode({ ...descriptor, braid: { readOverlays: [validOverlay] } }), graph, id)))
    .toEqual(new Map([['alice', parent], [validOverlay.overlayId, sha256Head]]));

  const selfBraid = encode({
    ...descriptor,
    braid: { readOverlays: [{ strandId: id, overlayId: MintId.strand('bob', id).encode(), kind: 'patch-log', headPatchSha: null, patchCount: 0 }] },
  });
  expect(() => pinnedStrandTips(readStrandBasisDescriptor(selfBraid, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT', message: 'The braid pin names the strand itself' }));

  const invalidMint = encode({
    ...descriptor,
    braid: { readOverlays: [{ strandId: braidId, overlayId: '@malformed', kind: 'patch-log', headPatchSha: null, patchCount: 0 }] },
  });
  expect(() => pinnedStrandTips(readStrandBasisDescriptor(invalidMint, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT', message: 'The braid pin has an invalid mint id' }));

  const omittedHead = encode({
    ...descriptor,
    braid: { readOverlays: [{ strandId: braidId, overlayId: MintId.strand('bob', braidId).encode(), kind: 'patch-log', patchCount: 0 }] },
  });
  expect(() => pinnedStrandTips(readStrandBasisDescriptor(omittedHead, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT' }));

  for (const badSha of ['', 'not-an-oid', 'A'.repeat(40)]) {
    const badBraid = encode({ ...descriptor, braid: { readOverlays: [{ ...validOverlay, headPatchSha: badSha }] } });
    expect(() => pinnedStrandTips(readStrandBasisDescriptor(badBraid, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT' }));
    const badBase = encode({ ...descriptor, baseObservation: { ...descriptor.baseObservation, frontier: { alice: badSha } } });
    expect(() => pinnedStrandTips(readStrandBasisDescriptor(badBase, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT' }));
  }

  for (const badWriter of ['', MintId.strand('alice', braidId).encode()]) {
    const badBaseWriter = encode({ ...descriptor, baseObservation: { ...descriptor.baseObservation, frontier: { [badWriter]: parent } } });
    expect(() => pinnedStrandTips(readStrandBasisDescriptor(badBaseWriter, graph, id))).toThrow(expect.objectContaining({ code: 'E_STRAND_CORRUPT' }));
  }
});

it('refuses a missing descriptor before reading revision payloads', async () => {
  const openCone = vi.fn();
  await expect(captureGitStrandTraversal({
    graph: 'events', strandId: 'b'.repeat(64), openCone, crypto: new NodeCryptoAdapter(),
    history: { readRef: async () => null, readRefTargets: async () => new Map() },
  })).rejects.toMatchObject({ code: 'E_STRAND_NOT_FOUND' });
  expect(openCone).not.toHaveBeenCalled();
});
