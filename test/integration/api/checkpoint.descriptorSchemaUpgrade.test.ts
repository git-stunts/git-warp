/** A pre-admission checkpoint requires an explicit replay before use. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ContentAddressableStore, { type AssetHandle } from '@git-stunts/git-cas';
import { buildCheckpointRef, buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { computeStateHash, projectState } from '../../../src/domain/services/state/StateSerializer.ts';
import { decodeCanonicalWarpFullState } from '../../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCheckpointRebuild from '../../../src/infrastructure/adapters/GitCheckpointRebuild.ts';
import BundleHandle from '../../../src/domain/storage/BundleHandle.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import type RuntimeStorageProviderPort from '../../../src/ports/RuntimeStorageProviderPort.ts';
import type { RuntimeStorageRequest, RuntimeStorageServices } from '../../../src/ports/RuntimeStorageProviderPort.ts';
import { createTestRepo } from './helpers/setup.ts';

const GRAPH = 'upgrade';
type OlderDescriptor = Readonly<{ schemaVersion: number; hasAdmissionEpoch: boolean }>;

/** 19.1.0 wrote schema 5 without an admission epoch. */
const SCHEMA_5: OlderDescriptor = { schemaVersion: 5, hasAdmissionEpoch: false };
/** An unreleased v21 build wrote schema 7 with the current epoch (#1120). */
const SCHEMA_7: OlderDescriptor = { schemaVersion: 7, hasAdmissionEpoch: true };
/** An unreleased v21 build wrote schema 8, without tombstoned dot limits (#1648). */
const SCHEMA_8: OlderDescriptor = { schemaVersion: 8, hasAdmissionEpoch: true };
const DESCRIPTOR_PATH = 'meta/descriptor';
const REPLAY_BASIS_MEMBER = 'roots/replay-basis';
const REPLAY_BASIS_ASSET = 'state.cbor';
const MATERIALIZATION_CACHE_NAMESPACE = 'git-warp/materializations';

type TestRepo = Awaited<ReturnType<typeof createTestRepo>>;

type FullStateLegacyFields = Readonly<{
  nodeAlive: object;
  edgeAlive: object;
  prop: object;
  observedFrontier: object;
  edgeBirthEvent: object;
}>;

type ForgedCheckpoint = Readonly<{
  checkpointSha: string;
  visibleProps: ReturnType<typeof projectState>['props'];
}>;

async function readBytes(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) {
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function* single(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

/** Re-encodes a full-v7 replay basis as the full-v5 bytes 19.1.0 wrote. */
function fullV5Bytes(repo: TestRepo, fullV6: Uint8Array): Uint8Array {
  const { nodeAlive, edgeAlive, prop, observedFrontier, edgeBirthEvent } =
    repo.codec.decode<FullStateLegacyFields>(fullV6);
  return repo.codec.encode({
    version: 'full-v5',
    nodeAlive,
    edgeAlive,
    prop,
    observedFrontier,
    edgeBirthEvent,
  });
}

/**
 * Rewrites the head checkpoint as 19.1.0 left it: an older descriptor, a
 * full-v5 replay basis and the state hash of that basis. A schema 7 checkpoint
 * keeps the current admission epoch, so only its descriptor schema is old.
 */
async function forgeOlderCheckpoint(
  repo: TestRepo,
  checkpointSha: string,
  older: OlderDescriptor = SCHEMA_5,
): Promise<ForgedCheckpoint> {
  const cas = ContentAddressableStore.createCbor({
    plumbing: repo.plumbing,
    chunking: { strategy: 'cdc' },
    applicationRefPrefixes: ['refs/warp/'],
  });
  try {
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.decodeCheckpoint(await repo.persistence.showNode(checkpointSha));
    const members: Array<[string, string]> = [];
    for await (const member of cas.bundles.iterateMemberReferences({ handle: message.bundleHandle.toString() })) {
      members.push([member.path, member.handle.toString()]);
    }
    const replayBundle = requireMember(members, REPLAY_BASIS_MEMBER);
    const replayAsset = await cas.bundles.getMemberReference({ handle: replayBundle, path: REPLAY_BASIS_ASSET });
    if (replayAsset === null || replayAsset.handle.kind !== 'asset') {
      throw new Error('expected a replay basis asset');
    }
    const assetHandle: AssetHandle = replayAsset.handle;
    const legacyBytes = fullV5Bytes(repo, await readBytes(cas.assets.open({ handle: assetHandle })));
    const legacyState = decodeCanonicalWarpFullState(legacyBytes, repo.codec);
    const legacyHash = await computeStateHash(legacyState, { codec: repo.codec, crypto: repo.crypto });

    const asset = await cas.assets.put({
      source: single(legacyBytes),
      slug: 'git-warp-materialization-replay-basis',
      filename: REPLAY_BASIS_ASSET,
    });
    const legacyReplayBundle = await cas.bundles.putOrdered({
      members: [[REPLAY_BASIS_ASSET, asset.handle]],
    });
    const { basisAdmissionEpoch, ...descriptor } = repo.codec.decode<Readonly<{ stateHash: string; basisAdmissionEpoch: string }>>(
      await cas.pages.get({ handle: requireMember(members, DESCRIPTOR_PATH) }),
    );
    expect(basisAdmissionEpoch).toBeDefined();
    const legacyDescriptor = await cas.pages.put({
      source: repo.codec.encode({
        ...descriptor,
        schemaVersion: older.schemaVersion,
        ...(older.hasAdmissionEpoch ? { basisAdmissionEpoch } : {}),
        stateHash: legacyHash,
      }),
    });
    const legacyRoot = await cas.bundles.putOrdered({
      members: members.map(([path, handle]): [string, string] => {
        if (path === DESCRIPTOR_PATH) {
          return [path, legacyDescriptor.handle.toString()];
        }
        if (path === REPLAY_BASIS_MEMBER) {
          return [path, legacyReplayBundle.handle.toString()];
        }
        return [path, handle];
      }),
    });
    const { basisAdmissionEpoch: currentEpoch, ...legacyMessage } = message;
    expect(currentEpoch).toBeDefined();
    const published = await cas.publications.commit({
      root: legacyRoot.handle,
      commit: {
        parents: [checkpointSha],
        message: DEFAULT_COMMIT_MESSAGE_CODEC.encodeCheckpoint({
          ...legacyMessage,
          ...(older.hasAdmissionEpoch && currentEpoch !== undefined ? { basisAdmissionEpoch: currentEpoch } : {}),
          stateHash: legacyHash,
          bundleHandle: new BundleHandle(legacyRoot.handle.toString()),
        }),
      },
      ref: { name: buildCheckpointRef(GRAPH), expected: checkpointSha },
    });
    // 19.1.0 left its cache entries under schema 5 keys, which this runtime
    // never looks up. Dropping the entries this runtime just wrote leaves the
    // cache as the upgrade finds it.
    const cache = await cas.caches.open({ namespace: MATERIALIZATION_CACHE_NAMESPACE });
    for (const entry of (await cache.inspect()).entries) {
      await cache.remove(entry.key);
    }
    return { checkpointSha: published.commitId, visibleProps: projectState(legacyState).props };
  } finally {
    await cas.close();
  }
}

function requireMember(members: ReadonlyArray<[string, string]>, path: string): string {
  const member = members.find(([candidate]) => candidate === path);
  if (member === undefined) {
    throw new Error(`expected checkpoint member ${path}`);
  }
  return member[1];
}

describe('API: checkpoint written under an earlier descriptor schema', () => {
  let repo: TestRepo | null = null;

  beforeEach(async () => {
    repo = await createTestRepo('checkpoint-descriptor-upgrade');
  });

  afterEach(async () => {
    await repo?.cleanup();
  });

  it.each([SCHEMA_5, SCHEMA_7, SCHEMA_8])('refuses schema $schemaVersion state until explicit repair replays the lifecycle history', async (older) => {
    if (repo === null) {
      throw new Error('Test repository is not initialized');
    }
    const writer = await repo.openGraph(GRAPH, 'w1');
    await (await writer.createPatch()).addNode('n').setProperty('n', 'color', 'red').commit();
    await writer.materialize();
    await (await writer.createPatch()).removeNode('n').commit();
    await writer.materialize();
    await (await writer.createPatch()).addNode('n').commit();
    await writer.materialize();
    const forged = await forgeOlderCheckpoint(repo, await writer.createCheckpoint(), older);

    // The forged checkpoint shows what resuming from it would show.
    expect(forged.visibleProps).toEqual([{ node: 'n', key: 'color', value: 'red' }]);

    await expect((async () => {
      const stale = await repo.openGraph(GRAPH, 'w1');
      return await stale.materialize();
    })()).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await repairCheckpoint(repo);
    const upgraded = await repo.openGraph(GRAPH, 'w1');
    await expect(upgraded.materialize()).resolves.toBeDefined();
    expect(await upgraded.getNodes()).toEqual(['n']);
    expect(await upgraded.getNodeProps('n')).toEqual({});

    expect(await repo.persistence.readRef(buildCheckpointRef(GRAPH))).not.toBe(forged.checkpointSha);
    expect(await repo.persistence.readRef(`refs/warp-local/${GRAPH}/basis-archive/checkpoint/${forged.checkpointSha}`)).toBe(forged.checkpointSha);
    const reopened = await repo.openGraph(GRAPH, 'w1');
    await reopened.materialize();
    expect(await reopened.getNodeProps('n')).toEqual({});
  });

  it('keeps the retired checkpoint unavailable after the live checkpoint is rebuilt', async () => {
    if (repo === null) {
      throw new Error('Test repository is not initialized');
    }
    const writer = await repo.openGraph(GRAPH, 'w1');
    await (await writer.createPatch()).addNode('n').setProperty('n', 'color', 'red').commit();
    await writer.materialize();
    await (await writer.createPatch()).removeNode('n').commit();
    await writer.materialize();
    await (await writer.createPatch()).addNode('n').commit();
    await writer.materialize();
    const currentCheckpoint = await writer.createCheckpoint();
    await (await writer.createPatch()).setProperty('n', 'size', 'large').commit();
    const forged = await forgeOlderCheckpoint(repo, currentCheckpoint);
    await repairCheckpoint(repo);

    // materializeAt() runs only on a runtime without a trie store; the
    // session-backed line refuses it before reading any checkpoint.
    const storage = new GitCasRepositoryAdapter({
      plumbing: repo.plumbing,
      history: repo.persistence,
      clock: getDefaultRuntimeHostNodePorts().clock,
    });
    try {
      const reader = await repo.openGraph(GRAPH, 'w1', { runtimeStorage: withoutTrieStore(storage) });
      await expect(reader.materializeAt(forged.checkpointSha)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
      await reader.materialize();
      expect(await reader.getNodeProps('n')).toEqual({ size: 'large' });
    } finally {
      await storage.close();
    }
  });
});

async function repairCheckpoint(repo: TestRepo): Promise<void> {
  const { codec, crypto, commitMessageCodec, clock } = getDefaultRuntimeHostNodePorts();
  const runtime = new GitCasRepositoryAdapter({ plumbing: repo.plumbing, history: repo.persistence, clock });
  try {
    const services = await runtime.createBasisRebuildServices({ timelineName: GRAPH, codec, crypto, commitMessageCodec });
    const tip = await repo.persistence.readRef(buildWriterRef(GRAPH, 'w1'));
    if (tip === null) { throw new Error('expected the fixture writer tip'); }
    const frontier = new Map([['w1', tip]]);
    const publication = new GitBasisRefPublication(repo.persistence);
    await new GitCheckpointRebuild({ storage: services, codec, crypto, publication }).run({
      graph: GRAPH, frontier, previous: await services.checkpoints.resolveHead(GRAPH),
    });
  } finally {
    await runtime.close();
  }
}

/** Supplies the repository's storage services without the trie store. */
function withoutTrieStore(storage: RuntimeStorageProviderPort): RuntimeStorageProviderPort {
  return {
    async createRuntimeStorageServices(request: RuntimeStorageRequest): Promise<RuntimeStorageServices> {
      const { trie, ...services } = await storage.createRuntimeStorageServices(request);
      expect(trie).toBeDefined();
      return services;
    },
  };
}
