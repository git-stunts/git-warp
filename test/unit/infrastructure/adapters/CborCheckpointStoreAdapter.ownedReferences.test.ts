/**
 * #1310 (ruling issuecomment-7420032234): checkpoint creation marks a
 * checkpoint whose state holds owned graph reference facts, in the same
 * commit as the checkpoint, and the bounded basis reports the mark from the
 * commit message alone: no asset or state is read for it. The mark follows
 * the ownership facts of the state: an owned attach marks it, a live attach
 * does not.
 */

import { describe, expect, it, vi } from 'vitest';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import MaterializationRoot from '../../../../src/domain/materialization/MaterializationRoot.ts';
import MaterializationRoots from '../../../../src/domain/materialization/MaterializationRoots.ts';
import { MetaShard } from '../../../../src/domain/artifacts/MetaShard.ts';
import { ProvenanceIndex } from '../../../../src/domain/services/provenance/ProvenanceIndex.ts';
import SavedOwnedReferenceMark from '../../../../src/domain/services/SavedOwnedReferenceMark.ts';
import { computeStateHash } from '../../../../src/domain/services/state/StateSerializer.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import BundleHandle from '../../../../src/domain/storage/BundleHandle.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import { CborCheckpointStoreAdapter } from '../../../../src/infrastructure/adapters/CborCheckpointStoreAdapter.ts';
import { CborIndexStoreAdapter } from '../../../../src/infrastructure/adapters/CborIndexStoreAdapter.ts';
import GitCasAssetStorageAdapter from '../../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitCasMaterializationStoreAdapter from '../../../../src/infrastructure/adapters/GitCasMaterializationStoreAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { CheckpointRecord } from '../../../../src/ports/CheckpointStorePort.ts';
import { CborCheckpointStoreAdapter as V20CheckpointStoreAdapter } from '../../../integration/application/fixtures/CheckpointStoreBaseline.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { apply, node, SLOT_NAME, writer, written } from '../../domain/graph/reference/referenceAttachHarness.ts';

function createFixture() {
  const codec = new CborCodec();
  const crypto = new NodeCryptoAdapter();
  const history = new InMemoryGraphAdapter();
  const cas = new InMemoryGitCasFacade({ history, storage: new InMemoryBlobStorageAdapter() });
  const indexes = new CborIndexStoreAdapter({ codec, assetStorage: new GitCasAssetStorageAdapter({ cas }), cas });
  const materializations = new GitCasMaterializationStoreAdapter({ cas, codec, crypto, laneName: 'test' });
  const checkpoints = new CborCheckpointStoreAdapter({ codec, crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history, cas });
  return { codec, crypto, history, cas, indexes, materializations, checkpoints };
}

/** A state with node `item`, and an owned or live attach on it, reduced with admission open. */
function attachedState(kind: 'owned' | 'live'): WarpState {
  const base = apply(WarpState.empty(), written(writer('seed', WarpState.empty()).addNode('item')));
  const reference = kind === 'owned' ? owned('team/child') : live('team/live');
  return apply(base, written(writer('mallory', base).attachReference(node('item'), SLOT_NAME, reference)));
}

/** A checkpoint record of `state` with a retained materialization that has a bounded index root. */
async function record(fixture: ReturnType<typeof createFixture>, state: WarpState): Promise<CheckpointRecord> {
  const frontier = new Map([['seed', 'a'.repeat(40)]]);
  const indexRoot = await fixture.indexes.writeShards(WarpStream.from([
    new MetaShard({ shardKey: 'aa', nodeToGlobal: [['item', 0]], nextLocalId: 1, alive: new Uint8Array([1]) }),
  ]), { memberStorage: 'page', expectedShardCount: 1, maxShardBytes: 1024 });
  const adjacency = await fixture.cas.bundles.putOrdered({ members: [] });
  const unavailable = MaterializationRoot.unavailable();
  const roots = new MaterializationRoots({
    adjacency: MaterializationRoot.retained(new BundleHandle(adjacency.handle.toString())), edgeAlive: unavailable, edgeBirths: unavailable,
    frontier: unavailable, nodeAlive: unavailable, properties: unavailable, provenanceSupport: unavailable,
    replayBasis: unavailable, roaringIndexes: MaterializationRoot.retained(indexRoot),
  });
  const stateHash = await computeStateHash(state, { codec: fixture.codec, crypto: fixture.crypto });
  const materialization = await fixture.materializations.retain({
    coordinate: new MaterializationCoordinate({ frontier, ceiling: null }), roots, stateHash, replayBasis: state,
    provenanceSupport: ProvenanceIndex.empty(),
  });
  return { graphName: 'test', state, frontier, appliedVV: state.observedFrontier, stateHash, parents: [], materialization };
}

describe('checkpoint owned-references mark (#1310)', () => {
  it('marks a checkpoint whose state holds an owned fact, in the checkpoint commit', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture, attachedState('owned')));

    expect(await fixture.history.showNode(published.checkpointSha)).toContain('eg-owned-references: held');
  });

  it('reports the mark on the bounded basis without opening any asset', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture, attachedState('owned')));
    const open = vi.fn(fixture.cas.assets.open);
    const reader = new CborCheckpointStoreAdapter({
      codec: fixture.codec, crypto: fixture.crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history: fixture.history,
      cas: { assets: { open }, pages: fixture.cas.pages, bundles: fixture.cas.bundles, publications: fixture.cas.publications },
    });
    const loadCheckpoint = vi.spyOn(reader, 'loadCheckpoint');

    const basis = await reader.loadBasis(published.checkpointSha, 'test');

    expect(basis.ownedReferences).toBe(SavedOwnedReferenceMark.HELD);
    expect(open).not.toHaveBeenCalled();
    expect(loadCheckpoint).not.toHaveBeenCalled();
  });

  it('is read without its mark by the frozen v20.0.0 reader, which ignores the trailer (the unsupported-downgrade limit)', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture, attachedState('owned')));
    const v20Reader = new V20CheckpointStoreAdapter({
      codec: fixture.codec, crypto: fixture.crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history: fixture.history, cas: fixture.cas,
    });

    expect((await v20Reader.loadBasis(published.checkpointSha, 'test')).ownedReferences).toBe(SavedOwnedReferenceMark.NONE);
  });

  it('leaves a checkpoint unmarked when its state holds only a live reference or none', async () => {
    const fixture = createFixture();
    for (const state of [attachedState('live'), WarpState.empty()]) {
      const published = await fixture.checkpoints.publishCheckpoint(await record(fixture, state));

      expect(await fixture.history.showNode(published.checkpointSha)).not.toContain('eg-owned-references');
      expect((await fixture.checkpoints.loadBasis(published.checkpointSha, 'test')).ownedReferences).toBe(SavedOwnedReferenceMark.NONE);
    }
  });
});
