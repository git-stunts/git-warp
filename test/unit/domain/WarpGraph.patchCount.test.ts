import { describe, it, expect, vi, beforeEach } from 'vitest';
import { openMemoryRuntimeHostProduct as openRuntimeHostProduct } from '../../helpers/MemoryRuntimeHost.ts';
import { encode } from '../../../src/infrastructure/codecs/CborCodec.ts';
import { encodePatchMessage } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { createWarpGraphMockPersistence as createMockPersistence } from '../../helpers/warpGraphTestUtils.ts';
import { createMockPatch } from '../../helpers/WarpGraphPatchFixtures.ts';

/**
 * Creates a minimal schema:2 patch object.
 */
function createPatch(/** @type {any} */ writer, /** @type {any} */ lamport, /** @type {any} */ nodeId) {
  return {
    schema: 2,
    writer,
    lamport,
    context: { [writer]: lamport },
    ops: [{ type: 'NodeAdd', node: nodeId, dot: { writerId: writer, counter: lamport } }],
  };
}

/**
 * A fake 40-char hex SHA for use in tests.
 * Converts the input to a hex string padded/truncated to exactly 40 hex chars.
 */
function fakeSha(/** @type {any} */ label) {
  const hex = Buffer.from(String(label)).toString('hex');
  return hex.padEnd(40, 'a').slice(0, 40);
}

/**
 * Builds a chain of N patch commits for a given writer. Sets up
 * persistence mocks so that _loadWriterPatches walks the chain.
 *
 * Returns the tip SHA so it can be wired to readRef.
 */
function buildPatchChain(/** @type {any} */ persistence, /** @type {any} */ writer, /** @type {any} */ count) {
    const shas = ([]) as any[];
  for (let i = 1; i <= count; i++) {
    shas.push(fakeSha(`${writer}${i}`));
  }

  {
    // getNodeInfo returns commit info (message + parents)
    persistence.getNodeInfo.mockImplementation((/** @type {any} */ querySha) => {
      // Find the matching SHA among all configured commits
      for (let j = 0; j < count; j++) {
        if (querySha === shas[j]) {
          const l = j + 1;
          createPatch(writer, l, `n:${writer}:${l}`);
          const po = fakeSha(`blob-${writer}-${l}`);
          const m = encodePatchMessage({
            graph: 'test',
            writer,
            lamport: l,
            patchOid: po,
            schema: 2,
          });
          const par = j < count - 1 ? [shas[j + 1]] : [];
          return Promise.resolve({ message: m, parents: par });
        }
      }
      return Promise.resolve({ message: '', parents: [] });
    });

    // readBlob returns CBOR for the patch
    persistence.readBlob.mockImplementation((/** @type {any} */ oid) => {
      for (let j = 0; j < count; j++) {
        const l = j + 1;
        const po = fakeSha(`blob-${writer}-${l}`);
        if (oid === po) {
          const p = createPatch(writer, l, `n:${writer}:${l}`);
          return Promise.resolve(encode(p));
        }
      }
      return Promise.resolve(Buffer.alloc(0));
    });
  }

  // tip is the newest commit (index 0)
  return shas[0];
}

describe('AP/CKPT/2: _patchesSinceCheckpoint tracking', () => {
    let persistence;
    let graph;

  beforeEach(async () => {
    persistence = createMockPersistence();
    graph = await openRuntimeHostProduct({
      persistence,
      graphName: 'test',
      writerId: 'w1',
      autoMaterialize: false,
    });
  });

  it('starts at 0 after construction', () => {
    expect(graph._patchesSinceCheckpoint).toBe(0);
  });

  it('remains 0 after materialize with no writers', async () => {
    // listRefs returns [] (no writers) — default mock
    // readRef returns null for checkpoint ref
    persistence.readRef.mockResolvedValue(null);

    await graph.materialize();

    expect(graph._patchesSinceCheckpoint).toBe(0);
  });

  it('equals total patch count after materialize without checkpoint', async () => {
    const patchCount = 5;
    const tipSha = buildPatchChain(persistence, 'w1', patchCount);

    // checkpoint ref returns null (no checkpoint)
    persistence.readRef.mockImplementation((/** @type {any} */ ref) => {
      if (ref === 'refs/warp/test/checkpoints/head') {
        return Promise.resolve(null);
      }
      if (ref === 'refs/warp/test/writers/w1') {
        return Promise.resolve(tipSha);
      }
      return Promise.resolve(null);
    });

    // discoverWriters needs listRefs to return the writer ref
    persistence.listRefs.mockResolvedValue([
      'refs/warp/test/writers/w1',
    ]);

    await graph.materialize();

    expect(graph._patchesSinceCheckpoint).toBe(patchCount);
  });

  it('golden path: checkpoint then 10 patches yields count = 10', async () => {
    const patchCount = 10;

    // Simulate materialization from a checkpoint and an explicit live frontier.
    const { createEmptyState } = await import(
      '../../../src/domain/services/JoinReducer.ts'
    );

    const checkpointState = createEmptyState();

    // Build 10 fake patch objects for the checkpoint suffix stream.
    const patches: any[] = [];
    for (let i = 1; i <= patchCount; i++) {
      patches.push({
        patch: createPatch('w1', i, `n:w1:${i}`),
        sha: fakeSha(i),
      });
    }

    // Mock _loadLatestCheckpoint to return a checkpoint
    vi.spyOn(graph, '_loadLatestCheckpoint').mockResolvedValue({
      schema: 5,
      state: checkpointState,
      frontier: new Map(),
    });
    vi.spyOn(graph, 'getFrontier').mockResolvedValue(new Map([
      ['w1', patches[patches.length - 1].sha],
    ]));
    vi.spyOn(graph, '_loadPatchChainFromSha').mockResolvedValue(patches);

    await graph.materialize();

    expect(graph._patchesSinceCheckpoint).toBe(10);
  });

  it('increments by 1 after createPatch().commit()', async () => {
    // readRef returns null (no existing writer ref) for _nextLamport
    persistence.readRef.mockResolvedValue(null);
    persistence.writeBlob.mockResolvedValue(fakeSha('blob'));
    persistence.writeTree.mockResolvedValue(fakeSha('tree'));
    persistence.commitNodeWithTree.mockResolvedValue(fakeSha('commit'));
    persistence.updateRef.mockResolvedValue(undefined);

    expect(graph._patchesSinceCheckpoint).toBe(0);

    const builder = await graph.createPatch();
    await builder.addNode('n:1').commit();

    expect(graph._patchesSinceCheckpoint).toBe(1);
  });

  it('accumulates: materialize sets base, then commit increments', async () => {
    const patchCount = 3;
    const tipSha = buildPatchChain(persistence, 'w1', patchCount);

    // Phase 1: materialize with 3 patches (no checkpoint)
    persistence.readRef.mockImplementation((/** @type {any} */ ref) => {
      if (ref === 'refs/warp/test/checkpoints/head') {
        return Promise.resolve(null);
      }
      if (ref === 'refs/warp/test/writers/w1') {
        return Promise.resolve(tipSha);
      }
      return Promise.resolve(null);
    });
    persistence.listRefs.mockResolvedValue([
      'refs/warp/test/writers/w1',
    ]);

    await graph.materialize();
    expect(graph._patchesSinceCheckpoint).toBe(3);
    await persistence.updateRef('refs/warp/test/writers/w1', tipSha);

    // Phase 2: commit a new patch
    // After materialize, readRef for writer ref returns tipSha
    // showNode needs to return a patch message for _nextLamport
    const tipMessage = encodePatchMessage({
      graph: 'test',
      writer: 'w1',
      lamport: patchCount,
      patchOid: fakeSha(`blob-w1-${patchCount}`),
      schema: 2,
    });
    persistence.showNode.mockResolvedValue(tipMessage);
    persistence.writeBlob.mockResolvedValue(fakeSha('new-blob'));
    persistence.writeTree.mockResolvedValue(fakeSha('new-tree'));
    persistence.commitNodeWithTree.mockResolvedValue(fakeSha('new-commit'));
    persistence.updateRef.mockResolvedValue(undefined);

    const builder = await graph.createPatch();
    await builder.addNode('n:new').commit();

    expect(graph._patchesSinceCheckpoint).toBe(4);
  });

  it('subsequent commits each increment by 1', async () => {
    persistence.readRef.mockResolvedValue(null);
    persistence.writeBlob.mockResolvedValue(fakeSha('blob'));
    persistence.writeTree.mockResolvedValue(fakeSha('tree'));
    persistence.commitNodeWithTree.mockResolvedValue(fakeSha('commit'));
    persistence.updateRef.mockResolvedValue(undefined);

    const builder1 = await graph.createPatch();
    await builder1.addNode('n:1').commit();
    expect(graph._patchesSinceCheckpoint).toBe(1);

    // For second commit, readRef now returns the previous commit SHA
    persistence.readRef.mockResolvedValue(fakeSha('commit'));
    const parent = createMockPatch({ sha: fakeSha('commit'), patchOid: fakeSha('blob'), graphName: 'test', writerId: 'w1', lamport: 1 });
    persistence.showNode.mockResolvedValue(parent.message);
    persistence.getNodeInfo.mockResolvedValue(parent.nodeInfo);
    persistence.readBlob.mockResolvedValue(parent.patchBuffer);

    const builder2 = await graph.createPatch();
    await builder2.addNode('n:2').commit();
    expect(graph._patchesSinceCheckpoint).toBe(2);
  });
});
