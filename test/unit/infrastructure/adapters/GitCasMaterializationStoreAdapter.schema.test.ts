/**
 * A materialization cache entry written by an older runtime is never served.
 *
 * Schema 6 is the first whose property roots and replay basis apply the node
 * lifecycle visibility rule. Schema 7 adds node-wide property clears. Schema 8
 * is the first whose node and edge trie roots hold a removed dot dead on every
 * element (#1120): a schema 7 trie can hold it live beside a replay basis that
 * holds it dead. Schema 9 is the first whose node lifecycle receipt carries the
 * tombstoned dot limits (#1648). So the current runtime must miss an entry of an earlier
 * schema, and a direct read of its bundle must require a rebuild.
 */
import { describe, expect, it } from 'vitest';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import MaterializationRoot from '../../../../src/domain/materialization/MaterializationRoot.ts';
import MaterializationRoots from '../../../../src/domain/materialization/MaterializationRoots.ts';
import BundleHandle from '../../../../src/domain/storage/BundleHandle.ts';
import GitCasMaterializationCacheKey from '../../../../src/infrastructure/adapters/GitCasMaterializationCacheKey.ts';
import { materializationDescriptorData } from '../../../../src/infrastructure/adapters/GitCasMaterializationDescriptor.ts';
import GitCasMaterializationSnapshotReader from '../../../../src/infrastructure/adapters/GitCasMaterializationSnapshotReader.ts';
import GitCasMaterializationStoreAdapter from '../../../../src/infrastructure/adapters/GitCasMaterializationStoreAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const CACHE_NAMESPACE = 'git-warp/materializations';
const LANE = 'events';

async function nodeAliveOnlyRoots(cas: InMemoryGitCasFacade): Promise<MaterializationRoots> {
  const page = await cas.pages.put({ source: new Uint8Array([1]) });
  const bundle = await cas.bundles.putOrdered({ members: [['root', page.handle]] });
  return new MaterializationRoots({
    adjacency: MaterializationRoot.unavailable(),
    edgeAlive: MaterializationRoot.empty(),
    edgeBirths: MaterializationRoot.unavailable(),
    frontier: MaterializationRoot.unavailable(),
    nodeAlive: MaterializationRoot.retained(new BundleHandle(bundle.handle.toString())),
    properties: MaterializationRoot.empty(),
    provenanceSupport: MaterializationRoot.unavailable(),
    replayBasis: MaterializationRoot.unavailable(),
    roaringIndexes: MaterializationRoot.unavailable(),
  });
}

function requireMember(members: readonly [string, string][], path: string): string {
  const member = members.find(([candidate]) => candidate === path);
  if (member === undefined) {
    throw new Error(`Expected materialization member ${path}`);
  }
  return member[1];
}

describe('materialization cache entries across a descriptor schema bump', () => {
  it('refuses a pre-ownership descriptor through exact, predecessor and snapshot reads', async () => {
    const cas = new InMemoryGitCasFacade({ history: new InMemoryGraphAdapter(), storage: new InMemoryBlobStorageAdapter() });
    const crypto = new NodeCryptoAdapter();
    const adapter = new GitCasMaterializationStoreAdapter({ cas, codec: defaultCodec, crypto, laneName: LANE });
    const coordinate = new MaterializationCoordinate({ frontier: new Map([['writer-a', 'patch-a']]), ceiling: 3 });
    const roots = await nodeAliveOnlyRoots(cas);
    const retained = await adapter.retain({ coordinate, roots, stateHash: null });
    const descriptorPage = requireMember(cas.readBundleMembers(retained.bundle.toString()), 'meta/descriptor');
    const descriptor = materializationDescriptorData({ coordinate, stateHash: null, laneName: LANE, roots });
    const prior = Object.fromEntries(Object.entries(descriptor).filter(([key]) => key !== 'basisAdmissionEpoch'));
    cas.replaceStoredPage(descriptorPage, defaultCodec.encode(prior));
    const reader = new GitCasMaterializationSnapshotReader({ cas, codec: defaultCodec, crypto });
    const target = new MaterializationCoordinate({ frontier: new Map([['writer-a', 'patch-b']]), ceiling: 6 });
    const refusal = { code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' };

    await expect(adapter.acquireExact(coordinate)).rejects.toMatchObject(refusal);
    await expect(adapter.acquireBestCompatiblePredecessor(target, () => Promise.resolve(true))).rejects.toMatchObject(refusal);
    await expect(reader.readBasis(retained.bundle)).rejects.toMatchObject(refusal);
    await adapter.close();
  });

  it.each([5, 6, 7, 8])('does not serve an entry written under descriptor schema %s', async (olderSchema) => {
    const cas = new InMemoryGitCasFacade({ history: new InMemoryGraphAdapter(), storage: new InMemoryBlobStorageAdapter() });
    const crypto = new NodeCryptoAdapter();
    const adapter = new GitCasMaterializationStoreAdapter({ cas, codec: defaultCodec, crypto, laneName: LANE });
    const coordinate = new MaterializationCoordinate({ frontier: new Map([['writer-a', 'patch-a']]), ceiling: 3 });
    const roots = await nodeAliveOnlyRoots(cas);
    const retained = await adapter.retain({ coordinate, roots, stateHash: null });

    // Rewrite the entry as an older runtime left it: an older descriptor
    // under the key of its schema for the same lane and coordinate.
    const descriptorPage = requireMember(cas.readBundleMembers(retained.bundle.toString()), 'meta/descriptor');
    cas.replaceStoredPage(descriptorPage, defaultCodec.encode({
      ...materializationDescriptorData({ coordinate, stateHash: null, laneName: LANE, roots }),
      schemaVersion: olderSchema,
    }));
    const cache = await cas.caches.open({ namespace: CACHE_NAMESPACE });
    const [currentKey] = cas.readCacheKeys(CACHE_NAMESPACE);
    const hit = currentKey === undefined ? null : await cache.get(currentKey);
    if (currentKey === undefined || hit === null) {
      throw new Error('Expected the retained materialization in the cache');
    }
    const olderKey = await new GitCasMaterializationCacheKey({ codec: defaultCodec, crypto, laneName: LANE })
      .forCoordinate(coordinate, olderSchema);
    await cache.remove(currentKey);
    await cache.put(olderKey, hit.handle);

    expect(cas.readCacheKeys(CACHE_NAMESPACE)).toEqual([olderKey]);
    expect(await adapter.acquireExact(coordinate)).toBeNull();
    const later = new MaterializationCoordinate({ frontier: new Map([['writer-a', 'patch-b']]), ceiling: 6 });
    expect(await adapter.acquireBestCompatiblePredecessor(later, () => Promise.resolve(true))).toBeNull();
    const reader = new GitCasMaterializationSnapshotReader({ cas, codec: defaultCodec, crypto });
    await expect(reader.readBasis(retained.bundle)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await adapter.close();
  });
});
