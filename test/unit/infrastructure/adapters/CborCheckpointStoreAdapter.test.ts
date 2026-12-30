import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { describe, expect, it, vi } from 'vitest';
import { RetentionWitness } from '@git-stunts/git-cas';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import ShallowHistoryError from '../../../../src/domain/errors/ShallowHistoryError.ts';
import { buildCoverageRef } from '../../../../src/domain/utils/RefLayout.ts';
import { LWWRegister } from '../../../../src/domain/crdt/LWW.ts';
import ORSet from '../../../../src/domain/crdt/ORSet.ts';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import ReferenceState from '../../../../src/domain/graph/reference/ReferenceState.ts';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import MaterializationOwnedReferenceMark from '../../../../src/domain/materialization/MaterializationOwnedReferenceMark.ts';
import MaterializationHandle from '../../../../src/domain/materialization/MaterializationHandle.ts';
import MaterializationRoot from '../../../../src/domain/materialization/MaterializationRoot.ts';
import MaterializationRoots from '../../../../src/domain/materialization/MaterializationRoots.ts';
import BundleHandle from '../../../../src/domain/storage/BundleHandle.ts';
import { MetaShard } from '../../../../src/domain/artifacts/MetaShard.ts';
import { PropertyShard } from '../../../../src/domain/artifacts/PropertyShard.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { ProvenanceIndex } from '../../../../src/domain/services/provenance/ProvenanceIndex.ts';
import { computeStateHash } from '../../../../src/domain/services/state/StateSerializer.ts';
import type { PropValue } from '../../../../src/domain/types/PropValue.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import {
  CborCheckpointStoreAdapter,
  type GitCasCheckpointFacade,
} from '../../../../src/infrastructure/adapters/CborCheckpointStoreAdapter.ts';
import { CborIndexStoreAdapter } from '../../../../src/infrastructure/adapters/CborIndexStoreAdapter.ts';
import GitCasAssetStorageAdapter from '../../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitCasMaterializationStoreAdapter from '../../../../src/infrastructure/adapters/GitCasMaterializationStoreAdapter.ts';
import GitCasMaterializationSnapshotReader from '../../../../src/infrastructure/adapters/GitCasMaterializationSnapshotReader.ts';
import {
  materializationDescriptorData,
} from '../../../../src/infrastructure/adapters/GitCasMaterializationDescriptor.ts';
import {
  materializationMembers,
} from '../../../../src/infrastructure/adapters/GitCasMaterializationBundle.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import {
  DEFAULT_COMMIT_MESSAGE_CODEC,
} from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import CheckpointStorePort, {
  type CheckpointRecord,
} from '../../../../src/ports/CheckpointStorePort.ts';
import {
  CHECKPOINT_STORAGE_FORMAT,
} from '../../../../src/ports/CommitMessageCodecPort.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import {
  encodeLegacyCheckpointMessage,
} from '../../../../scripts/migrations/v17.0.0/LegacyCheckpointCommitMessageCodec.ts';

function createState(): WarpState {
  const nodeAlive = ORSet.empty();
  nodeAlive.add('user:alice', Dot.create('w1', 1));
  nodeAlive.add('user:bob', Dot.create('w1', 2));
  const edgeAlive = ORSet.empty();
  edgeAlive.add('user:alice\0user:bob\0knows', Dot.create('w1', 3));
  const prop = new Map<string, LWWRegister<PropValue>>();
  prop.set('user:alice\0name', LWWRegister.set(new EventId(1, 'w1', 'a'.repeat(40), 0), 'Alice'));
  const observedFrontier = VersionVector.empty();
  observedFrontier.set('w1', 3);
  return new WarpState({ nodeAlive, edgeAlive, prop, observedFrontier, references: ReferenceState.empty() });
}

function createFixture() {
  const codec = new CborCodec();
  const crypto = new NodeCryptoAdapter();
  const history = new InMemoryGraphAdapter();
  const backing = new InMemoryBlobStorageAdapter();
  const cas = new InMemoryGitCasFacade({ history, storage: backing });
  const assets = new GitCasAssetStorageAdapter({ cas });
  const indexes = new CborIndexStoreAdapter({ codec, assetStorage: assets, cas });
  const materializations = new GitCasMaterializationStoreAdapter({
    cas,
    codec,
    crypto,
    laneName: 'test',
  });
  const checkpoints = new CborCheckpointStoreAdapter({
    codec,
    crypto,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    history,
    cas,
  });
  return {
    codec,
    crypto,
    history,
    backing,
    cas,
    assets,
    indexes,
    materializations,
    checkpoints,
  };
}

async function record(
  fixture: ReturnType<typeof createFixture>,
  options: {
    indexes?: boolean;
    parents?: string[];
    frontier?: Map<string, string>;
  } = {},
): Promise<CheckpointRecord> {
  const state = createState();
  const frontier = options.frontier ?? new Map([['w1', 'a'.repeat(40)]]);
  const coordinate = new MaterializationCoordinate({ frontier, ceiling: null });
  const adjacency = await fixture.cas.bundles.putOrdered({ members: [] });
  const unavailable = () => MaterializationRoot.unavailable();
  const indexRoot = options.indexes === true
    ? await fixture.indexes.writeShards(WarpStream.from([
      new MetaShard({
        shardKey: 'aa',
        nodeToGlobal: [['user:alice', 0]],
        nextLocalId: 1,
        alive: new Uint8Array([1]),
      }),
    ]), { memberStorage: 'page', expectedShardCount: 1, maxShardBytes: 1024 })
    : null;
  const propertyRoot = options.indexes === true
    ? await fixture.indexes.writeShards(WarpStream.from([
      new PropertyShard({
        shardKey: 'aa',
        schemaVersion: 2,
        entries: [['user:alice', { name: 'Alice' }]],
      }),
    ]), { memberStorage: 'page', expectedShardCount: 1, maxShardBytes: 1024 })
    : null;
  const roots = new MaterializationRoots({
    adjacency: MaterializationRoot.retained(
      new BundleHandle(adjacency.handle.toString()),
    ),
    edgeAlive: unavailable(),
    edgeBirths: unavailable(),
    frontier: unavailable(),
    nodeAlive: unavailable(),
    properties: propertyRoot === null
      ? unavailable()
      : MaterializationRoot.retained(propertyRoot),
    provenanceSupport: unavailable(),
    replayBasis: unavailable(),
    roaringIndexes: indexRoot === null
      ? unavailable()
      : MaterializationRoot.retained(indexRoot),
  });
  const stateHash = await computeStateHash(state, {
    codec: fixture.codec,
    crypto: fixture.crypto,
  });
  const materialization = await fixture.materializations.retain({
    coordinate,
    roots,
    stateHash,
    replayBasis: state,
    provenanceSupport: ProvenanceIndex.empty(),
  });
  return {
    graphName: 'test',
    state,
    frontier,
    appliedVV: state.observedFrontier,
    stateHash,
    parents: options.parents ?? [],
    materialization,
  };
}

function requireMaterialization(record: CheckpointRecord): MaterializationHandle {
  if (record.materialization === undefined) {
    throw new Error('expected retained materialization');
  }
  return record.materialization;
}

async function seedParents(fixture: ReturnType<typeof createFixture>, count: number): Promise<string[]> {
  const parents: string[] = [];
  for (let index = 0; index < count; index++) {
    parents.push(await fixture.history.commitNode({ message: `writer ${index}` }));
  }
  return parents;
}

async function reachableParents(fixture: ReturnType<typeof createFixture>, head: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const pending = [head];
  for (let sha = pending.pop(); sha !== undefined; sha = pending.pop()) {
    if (seen.has(sha)) { continue; }
    seen.add(sha);
    const info = await fixture.history.getNodeInfo(sha);
    expect(info.parents.length).toBeLessThanOrEqual(64);
    pending.push(...info.parents);
  }
  return seen;
}

describe('bounded checkpoint reachability', () => {
  it('refuses abbreviated parents before creating carriers or advancing the checkpoint', async () => {
    const fixture = createFixture();
    const parents = await seedParents(fixture, 65);
    const [first] = parents;
    if (first === undefined) { throw new Error('Expected parent'); }
    const old = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const input = await record(fixture, { parents: [first.slice(0, 12), ...parents.slice(1)] });
    const commit = vi.spyOn(fixture.history, 'commitNode');
    await expect(fixture.checkpoints.publishCheckpoint(input)).rejects.toMatchObject({ code: 'PUBLICATION_INVALID' });
    expect(commit).not.toHaveBeenCalled();
    expect(await fixture.checkpoints.resolveHead('test')).toBe(old.checkpointSha);
  });

  it('loads a retained checkpoint without optional provenance support', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const retained = requireMaterialization(input);
    const roots = retained.roots.withRoot('provenance-support', MaterializationRoot.unavailable());
    const descriptor = await fixture.cas.pages.put({
      source: fixture.codec.encode(materializationDescriptorData({
        coordinate: retained.coordinate, laneName: 'test', roots, stateHash: input.stateHash, ownedReferences: MaterializationOwnedReferenceMark.NONE,
      })),
    });
    const bundle = await fixture.cas.bundles.putOrdered({
      members: materializationMembers(descriptor.handle.toString(), roots),
    });
    const head = await commitBundleCheckpoint(fixture, new BundleHandle(bundle.handle.toString()), input.stateHash);
    const loaded = await fixture.checkpoints.loadCheckpoint(head);
    expect(loaded.provenanceIndex).toBeUndefined();
    expect(loaded.frontier).toEqual(input.frontier);
  });
  it.each([0, 63, 64, 65, 129, 4097])('retains the exact bundle and frontier for %i parents', async count => {
    const fixture = createFixture();
    const parents = await seedParents(fixture, count);
    const frontier = new Map(parents.map((sha, index) => [`writer-${index}`, sha]));
    const input = await record(fixture, { parents, frontier });
    const commit = vi.spyOn(fixture.history, 'commitNode');
    const published = await fixture.checkpoints.publishCheckpoint(input);
    const info = await fixture.history.getNodeInfo(published.checkpointSha);
    if (count <= 64) {
      expect(info.parents).toEqual(parents);
      expect(commit).not.toHaveBeenCalled();
    }
    const reachable = await reachableParents(fixture, published.checkpointSha);
    for (const sha of parents) { expect(reachable.has(sha)).toBe(true); }
    expect(published.bundleHandle.toString()).toBe(requireMaterialization(input).bundle.toString());
    const loaded = await fixture.checkpoints.loadCheckpoint(published.checkpointSha, 'test');
    expect(loaded.frontier).toEqual(frontier);
    expect(loaded.stateHash).toBe(input.stateHash);
    expect(loaded.schema).toBe(5);
  });

  it('deduplicates physical parents without changing the logical frontier', async () => {
    const fixture = createFixture();
    const [parent] = await seedParents(fixture, 1);
    if (parent === undefined) { throw new Error('Expected parent'); }
    const input = await record(fixture, { parents: Array.from({ length: 65 }, () => parent) });
    const commit = vi.spyOn(fixture.history, 'commitNode');
    const published = await fixture.checkpoints.publishCheckpoint(input);
    expect((await fixture.history.getNodeInfo(published.checkpointSha)).parents).toEqual([parent]);
    expect(commit).not.toHaveBeenCalled();
    expect((await fixture.checkpoints.loadCheckpoint(published.checkpointSha)).frontier).toEqual(input.frontier);
  });

  it.each([1, 2])('preserves the old checkpoint when carrier %i fails', async failure => {
    const fixture = createFixture();
    const old = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const parents = await seedParents(fixture, 65);
    const input = await record(fixture, { parents });
    const original = fixture.history.commitNode.bind(fixture.history);
    let calls = 0;
    const error = new Error('carrier failure');
    vi.spyOn(fixture.history, 'commitNode').mockImplementation(async options => {
      if (++calls === failure) { throw error; }
      return await original(options);
    });
    const publish = vi.spyOn(fixture.history, 'commitNodeWithTree');
    await expect(fixture.checkpoints.publishCheckpoint(input)).rejects.toBe(error);
    expect(publish).not.toHaveBeenCalled();
    expect(await fixture.checkpoints.resolveHead('test')).toBe(old.checkpointSha);
  });

  it('preserves the old checkpoint when final publication fails', async () => {
    const fixture = createFixture();
    const old = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const input = await record(fixture, { parents: await seedParents(fixture, 65) });
    const error = new Error('publication failure');
    vi.spyOn(fixture.history, 'commitNodeWithTree').mockRejectedValueOnce(error);
    await expect(fixture.checkpoints.publishCheckpoint(input)).rejects.toBe(error);
    expect(await fixture.checkpoints.resolveHead('test')).toBe(old.checkpointSha);
  });

  it('does not overwrite a concurrently published checkpoint after building carriers', async () => {
    const fixture = createFixture();
    const old = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const input = await record(fixture, { parents: await seedParents(fixture, 65) });
    const concurrent = await fixture.checkpoints.publishCheckpoint(await record(fixture, {
      parents: input.parents.slice(0, 1),
    }));
    await expect(fixture.checkpoints.publishCheckpoint({ ...input, expectedCheckpointSha: old.checkpointSha }))
      .rejects.toMatchObject({ code: 'E_REF_IO' });
    expect(await fixture.checkpoints.resolveHead('test')).toBe(concurrent.checkpointSha);
  });

  it('bounds the parallel coverage anchor and retains every parent', async () => {
    const fixture = createFixture();
    const parents = await seedParents(fixture, 129);
    const anchor = await fixture.checkpoints.publishCoverage({ graphName: 'test', parents });
    const reachable = await reachableParents(fixture, anchor);
    for (const parent of parents) { expect(reachable.has(parent)).toBe(true); }
    expect(await fixture.history.readRef('refs/warp/test/coverage/head')).toBe(anchor);
  });
});

async function commitBundleCheckpoint(
  fixture: ReturnType<typeof createFixture>,
  bundleHandle: BundleHandle,
  stateHash: string,
): Promise<string> {
  return await fixture.history.commitNode({
    parents: [],
    message: DEFAULT_COMMIT_MESSAGE_CODEC.encodeCheckpoint({
      kind: 'checkpoint',
      graph: 'test',
      stateHash,
      schema: 5,
      checkpointVersion: CHECKPOINT_STORAGE_FORMAT,
      basisAdmissionEpoch: DERIVED_BASIS_ADMISSION_EPOCH,
      bundleHandle,
    }),
  });
}

describe('CborCheckpointStoreAdapter materialization lifecycle', () => {
  it('is a CheckpointStorePort and requires every semantic dependency', () => {
    const { codec, crypto, history, assets, cas, checkpoints } = createFixture();
    expect(checkpoints).toBeInstanceOf(CheckpointStorePort);

    // @ts-expect-error Runtime dependency guard for JavaScript callers.
    expect(() => new CborCheckpointStoreAdapter({ crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history, cas }))
      .toThrow(/codec/);
    // @ts-expect-error Runtime dependency guard for JavaScript callers.
    expect(() => new CborCheckpointStoreAdapter({ codec, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history, cas }))
      .toThrow(/crypto/);
    // @ts-expect-error Runtime dependency guard for JavaScript callers.
    expect(() => new CborCheckpointStoreAdapter({ codec, crypto, history, cas }))
      .toThrow(/commitMessageCodec/);
  });

  it('publishes the exact retained materialization and round-trips state', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const published = await fixture.checkpoints.publishCheckpoint(input);
    const loaded = await fixture.checkpoints.loadCheckpoint(published.checkpointSha);

    expect(published.bundleHandle.toString()).toBe(input.materialization?.bundle.toString());
    expect(await fixture.checkpoints.resolveHead('test')).toBe(published.checkpointSha);
    expect(loaded.stateHash).toBe(input.stateHash);
    expect(loaded.state.nodeAlive.contains('user:alice')).toBe(true);
    expect(loaded.state.edgeAlive.contains('user:alice\0user:bob\0knows')).toBe(true);
    expect(loaded.frontier).toEqual(input.frontier);
    expect(loaded.appliedVV?.get('w1')).toBe(3);
    expect(loaded.indexShardHandles).toBeNull();
    expect(loaded.indexRoot).toBeNull();
    expect(loaded.propertyRoot).toBeNull();
    expect(loaded.provenanceIndex?.toJSON()).toEqual(ProvenanceIndex.empty().toJSON());
    expect(published.retention.reachability).toBe('anchored');
  });

  it('reads metadata without opening materialization payloads', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const published = await fixture.checkpoints.publishCheckpoint(input);
    const open = vi.fn(fixture.cas.assets.open);
    const getPage = vi.fn(fixture.cas.pages.get);
    const metadataReader = checkpointAdapter(fixture, {
      assets: { open },
      pages: { get: getPage },
      bundles: fixture.cas.bundles,
      publications: fixture.cas.publications,
    });

    await expect(metadataReader.readMetadata(published.checkpointSha)).resolves.toEqual({
      checkpointSha: published.checkpointSha,
      stateHash: input.stateHash,
      schema: 5,
    });
    expect(open).not.toHaveBeenCalled();
    expect(getPage).not.toHaveBeenCalled();
  });

  it('refuses a pre-ownership checkpoint before opening its saved materialization', async () => {
    const fixture = createFixture();
    const input = await record(fixture, { indexes: true });
    const published = await fixture.checkpoints.publishCheckpoint(input);
    const priorCheckpoint = await fixture.history.commitNode({
      parents: [],
      message: DEFAULT_COMMIT_MESSAGE_CODEC.encodeCheckpoint({
        kind: 'checkpoint',
        graph: 'test',
        stateHash: input.stateHash,
        schema: 5,
        checkpointVersion: CHECKPOINT_STORAGE_FORMAT,
        bundleHandle: published.bundleHandle,
      }),
    });
    const open = vi.fn(fixture.cas.assets.open);
    const getPage = vi.fn(fixture.cas.pages.get);
    const reader = checkpointAdapter(fixture, {
      assets: { open },
      pages: { get: getPage },
      bundles: fixture.cas.bundles,
      publications: fixture.cas.publications,
    });
    const refusal = { code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' };

    await expect(reader.readMetadata(priorCheckpoint)).rejects.toMatchObject(refusal);
    await expect(reader.loadBasis(priorCheckpoint)).rejects.toMatchObject(refusal);
    await expect(reader.loadCheckpoint(priorCheckpoint)).rejects.toMatchObject(refusal);
    expect(open).not.toHaveBeenCalled();
    expect(getPage).not.toHaveBeenCalled();
    expect(await reader.resolveHead('test')).toBe(published.checkpointSha);
  });

  it('refuses a commit that does not decode as a checkpoint, on every read', async () => {
    const fixture = createFixture();
    const other = await fixture.history.commitNode({ parents: [], message: 'not a checkpoint' });
    const refusal = {
      name: 'PersistenceError', code: 'E_CHECKPOINT_UNSUPPORTED_STORAGE',
      context: { checkpointSha: other }, cause: { name: 'MessageCodecError' },
    };

    await expect(fixture.checkpoints.readMetadata(other)).rejects.toMatchObject(refusal);
    await expect(fixture.checkpoints.loadBasis(other)).rejects.toMatchObject(refusal);
    await expect(fixture.checkpoints.loadCheckpoint(other)).rejects.toMatchObject(refusal);
  });

  it('keeps a defect of the message codec as it is', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const defect = new TypeError('codec defect');
    vi.spyOn(DEFAULT_COMMIT_MESSAGE_CODEC, 'decodeCheckpoint').mockImplementationOnce(() => { throw defect; });

    await expect(fixture.checkpoints.readMetadata(published.checkpointSha)).rejects.toBe(defect);
  });

  it('requires a rebuild of a checkpoint whose descriptor has an earlier schema', async () => {
    const fixture = createFixture();
    const input = await record(fixture, { indexes: true });
    const { bundle } = requireMaterialization(input);
    const page = fixture.cas.readBundleMembers(bundle.toString()).find(([path]) => path === 'meta/descriptor');
    if (page === undefined) {
      throw new Error('expected the checkpoint descriptor');
    }
    const descriptor = fixture.codec.decode<object>(await fixture.cas.pages.get({ handle: page[1], maxBytes: 1024 * 1024 }));
    fixture.cas.replaceStoredPage(page[1], fixture.codec.encode({ ...descriptor, schemaVersion: 7 }));
    const checkpointSha = await commitBundleCheckpoint(fixture, bundle, input.stateHash);
    const refusal = { code: 'E_DERIVED_BASIS_REBUILD_REQUIRED', context: { basis: bundle.toString() } };

    await expect(fixture.checkpoints.loadCheckpoint(checkpointSha)).rejects.toMatchObject(refusal);
    await expect(fixture.checkpoints.loadBasis(checkpointSha)).rejects.toMatchObject(refusal);
  });

  it('exposes retained logical and property roots as the bounded basis', async () => {
    const fixture = createFixture();
    const input = await record(fixture, { indexes: true });
    const published = await fixture.checkpoints.publishCheckpoint(input);
    const open = vi.fn(fixture.cas.assets.open);
    const basisReader = checkpointAdapter(fixture, {
      assets: { open },
      pages: fixture.cas.pages,
      bundles: fixture.cas.bundles,
      publications: fixture.cas.publications,
    });
    const basis = await basisReader.loadBasis(published.checkpointSha);

    expect(basis.indexRoot?.toString())
      .toBe(input.materialization?.roots.roaringIndexes.handle?.toString());
    expect(basis.propertyRoot?.toString())
      .toBe(input.materialization?.roots.properties.handle?.toString());
    expect(basis.indexShardHandles).toEqual({});
    expect(basis.frontier).toEqual(new Map([['w1', 'a'.repeat(40)]]));
    expect(open).not.toHaveBeenCalled();
  });

  it('fails closed when a retained materialization has no bounded indexes', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    await expect(fixture.checkpoints.loadBasis(published.checkpointSha))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_MISSING_INDEX' });
  });

  it('rejects graph mismatches before opening materialization payloads', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const open = vi.fn(fixture.cas.assets.open);
    const guardedReader = checkpointAdapter(fixture, {
      assets: { open },
      pages: fixture.cas.pages,
      bundles: fixture.cas.bundles,
      publications: fixture.cas.publications,
    });

    await expect(guardedReader.loadCheckpoint(published.checkpointSha, 'other'))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_GRAPH_MISMATCH' });
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects publication without a retained materialization', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const { materialization: _materialization, ...missing } = input;
    await expect(fixture.checkpoints.publishCheckpoint(missing))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_MISSING_MATERIALIZATION' });
  });

  it('rejects materialization state-hash and coordinate mismatches', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    await expect(fixture.checkpoints.publishCheckpoint({
      ...input,
      stateHash: 'f'.repeat(64),
    })).rejects.toMatchObject({ code: 'E_CHECKPOINT_MATERIALIZATION_MISMATCH' });

    const retained = input.materialization;
    if (retained === undefined) {
      throw new Error('expected retained materialization');
    }
    const ceiling = new MaterializationHandle({
      laneName: retained.laneName,
      bundle: retained.bundle,
      coordinate: new MaterializationCoordinate({
        frontier: retained.coordinate.frontier(),
        ceiling: 1,
      }),
      roots: retained.roots,
      stateHash: retained.stateHash,
      holdsOwnedFacts: retained.holdsOwnedFacts,
      retention: retained.retention,
    });
    await expect(fixture.checkpoints.publishCheckpoint({
      ...input,
      materialization: ceiling,
    })).rejects.toMatchObject({ code: 'E_CHECKPOINT_MATERIALIZATION_MISMATCH' });

    await expect(fixture.checkpoints.publishCheckpoint({
      ...input,
      frontier: new Map([['w1', 'b'.repeat(40)]]),
    })).rejects.toMatchObject({ code: 'E_CHECKPOINT_MATERIALIZATION_MISMATCH' });
  });

  it('compares checkpoint frontiers independent of map insertion order', async () => {
    const fixture = createFixture();
    const input = await record(fixture, {
      frontier: new Map([
        ['w1', 'a'.repeat(40)],
        ['w2', 'b'.repeat(40)],
      ]),
    });

    await expect(fixture.checkpoints.publishCheckpoint({
      ...input,
      frontier: new Map([...input.frontier].reverse()),
    })).resolves.toMatchObject({
      bundleHandle: input.materialization?.bundle,
    });
  });

  it('rejects loaded materialization state-hash and coordinate mismatches', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const retained = requireMaterialization(input);
    const wrongHashCheckpoint = await commitBundleCheckpoint(
      fixture,
      retained.bundle,
      'f'.repeat(64),
    );
    await expect(fixture.checkpoints.loadCheckpoint(wrongHashCheckpoint))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_MATERIALIZATION_MISMATCH' });

    const ceilingMaterialization = await fixture.materializations.retain({
      coordinate: new MaterializationCoordinate({
        frontier: input.frontier,
        ceiling: 1,
      }),
      roots: retained.roots,
      stateHash: input.stateHash,
      replayBasis: input.state,
      provenanceSupport: ProvenanceIndex.empty(),
    });
    const ceilingCheckpoint = await commitBundleCheckpoint(
      fixture,
      ceilingMaterialization.bundle,
      input.stateHash,
    );
    await expect(fixture.checkpoints.loadCheckpoint(ceilingCheckpoint))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_MATERIALIZATION_MISMATCH' });
  });

  it('rejects a malformed retained provenance support root', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const retained = requireMaterialization(input);
    const provenanceRoot = retained.roots.provenanceSupport;
    const provenanceHandle = provenanceRoot.handle;
    if (provenanceRoot.status !== 'retained' || provenanceHandle === null) {
      throw new Error('expected retained provenance support');
    }
    const wrongMember = await fixture.cas.bundles.putOrdered({ members: [] });
    fixture.cas.replaceBundleMembers(provenanceHandle.toString(), [
      ['provenance.cbor', wrongMember.handle.toString()],
    ]);
    const checkpoint = await commitBundleCheckpoint(
      fixture,
      retained.bundle,
      input.stateHash,
    );

    await expect(fixture.checkpoints.loadCheckpoint(checkpoint))
      .rejects.toMatchObject({ code: 'E_MATERIALIZATION_STORAGE' });
  });

  it('rejects a replay basis whose state hash disagrees with its descriptor', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const retained = requireMaterialization(input);
    const descriptorToken = fixture.cas.readBundleMembers(retained.bundle.toString())
      .find(([path]) => path === 'meta/descriptor')?.[1];
    if (descriptorToken === undefined) {
      throw new Error('expected materialization descriptor page');
    }
    const descriptor = fixture.codec.decode<Record<string, unknown>>(
      await fixture.cas.pages.get({ handle: descriptorToken }),
    );
    const wrongStateHash = 'f'.repeat(64);
    fixture.cas.replaceStoredPage(
      descriptorToken,
      fixture.codec.encode({ ...descriptor, stateHash: wrongStateHash }),
    );
    const checkpoint = await commitBundleCheckpoint(
      fixture,
      retained.bundle,
      wrongStateHash,
    );

    await expect(fixture.checkpoints.loadCheckpoint(checkpoint))
      .rejects.toMatchObject({ code: 'E_MATERIALIZATION_STORAGE' });
  });

  it.each([
    [null, 'checkpoint materialization is partial'],
    ['d'.repeat(64), 'checkpoint materialization has no replay basis'],
  ])('rejects incomplete materialization snapshots (stateHash=%s)', async (
    stateHash,
    message,
  ) => {
    const fixture = createFixture();
    const adjacency = await fixture.cas.bundles.putOrdered({ members: [] });
    const unavailable = () => MaterializationRoot.unavailable();
    const roots = new MaterializationRoots({
      adjacency: MaterializationRoot.retained(new BundleHandle(adjacency.handle.toString())),
      edgeAlive: unavailable(),
      edgeBirths: unavailable(),
      frontier: unavailable(),
      nodeAlive: unavailable(),
      properties: unavailable(),
      provenanceSupport: unavailable(),
      replayBasis: unavailable(),
      roaringIndexes: unavailable(),
    });
    const descriptor = await fixture.cas.pages.put({
      source: fixture.codec.encode(materializationDescriptorData({
        coordinate: new MaterializationCoordinate({ frontier: new Map(), ceiling: null }),
        laneName: 'test',
        roots,
        stateHash,
        ownedReferences: MaterializationOwnedReferenceMark.NONE,
      })),
    });
    const bundle = await fixture.cas.bundles.putOrdered({
      members: materializationMembers(descriptor.handle.toString(), roots),
    });
    const reader = new GitCasMaterializationSnapshotReader({
      cas: fixture.cas,
      codec: fixture.codec,
      crypto: fixture.crypto,
    });

    await expect(reader.read(new BundleHandle(bundle.handle.toString())))
      .rejects.toThrow(message);
  });

  it('rejects retired checkpoint envelopes', async () => {
    const fixture = createFixture();
    const checkpoint = await fixture.history.commitNodeWithTree({
      treeOid: fixture.history.emptyTree,
      parents: [],
      message: encodeLegacyCheckpointMessage({
        graph: 'test',
        stateHash: 'd'.repeat(64),
        schema: 5,
      }),
    });
    await expect(fixture.checkpoints.loadCheckpoint(checkpoint))
      .rejects.toThrow(/expected "v19"/iu);
  });

  it('rejects publication and retention witnesses for another bundle', async () => {
    const fixture = createFixture();
    const input = await record(fixture);
    const other = await fixture.cas.bundles.putOrdered({ members: [] });
    const publicationMismatch: GitCasCheckpointFacade = {
      assets: fixture.cas.assets,
      pages: fixture.cas.pages,
      bundles: fixture.cas.bundles,
      publications: {
        commit: async (request) => {
          const publication = await fixture.cas.publications.commit(request);
          return Object.freeze({ ...publication, root: other.handle });
        },
      },
    };
    await expect(checkpointAdapter(fixture, publicationMismatch).publishCheckpoint(input))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_PUBLICATION_MISMATCH' });

    const retentionMismatch: GitCasCheckpointFacade = {
      assets: fixture.cas.assets,
      pages: fixture.cas.pages,
      bundles: fixture.cas.bundles,
      publications: {
        commit: async (request) => {
          const publication = await fixture.cas.publications.commit(request);
          return Object.freeze({
            ...publication,
            witness: new RetentionWitness({
              handle: other.handle,
              policy: 'pinned',
              reachability: 'anchored',
              root: {
                kind: 'publication',
                namespace: publication.ref,
                ref: publication.ref,
                generation: publication.commitId,
                path: '/',
              },
              observedAt: new Date(0).toISOString(),
            }),
          });
        },
      },
    };
    await expect(checkpointAdapter(fixture, retentionMismatch).publishCheckpoint(input))
      .rejects.toMatchObject({ code: 'E_CHECKPOINT_RETENTION_MISMATCH' });
  });

  it('publishes coverage as a causal anchor of checkpoint parents', async () => {
    const fixture = createFixture();
    const published = await fixture.checkpoints.publishCheckpoint(await record(fixture));
    const anchor = await fixture.checkpoints.publishCoverage({
      graphName: 'test',
      parents: [published.checkpointSha],
    });
    expect(DEFAULT_COMMIT_MESSAGE_CODEC.detectKind(
      (await fixture.history.getNodeInfo(anchor)).message,
    )).toBe('anchor');
  });

  it('publishes no coverage of a writer history that a shallow clone cut (#1677)', async () => {
    const fixture = createFixture();
    const parents = await seedParents(fixture, 1);
    const refusal = new ShallowHistoryError({ commit: 'b'.repeat(40), parent: 'a'.repeat(40), ref: null });
    vi.spyOn(fixture.history, 'writerHistoryCut').mockResolvedValue(refusal as never);
    await expect(fixture.checkpoints.publishCoverage({ graphName: 'test', parents })).rejects.toBe(refusal);
    expect(await fixture.history.readRef(buildCoverageRef('test'))).toBeNull();
  });
});

function checkpointAdapter(
  fixture: ReturnType<typeof createFixture>,
  cas: GitCasCheckpointFacade,
): CborCheckpointStoreAdapter {
  return new CborCheckpointStoreAdapter({
    codec: fixture.codec,
    crypto: fixture.crypto,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    history: fixture.history,
    cas,
  });
}
