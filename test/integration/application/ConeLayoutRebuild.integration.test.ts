import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { GitStorage } from '../../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveConeWrites, resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalAddressResolver from '../../../src/domain/retained/OrdinalAddressResolver.ts';
import OrdinalGeometry from '../../../src/domain/retained/OrdinalGeometry.ts';
import RetainedGraphManifest from '../../../src/domain/retained/RetainedGraphManifest.ts';
import SelectionDirectoryBranch from '../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { buildConeRetainedRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter, { CONE_TRIE_LAYOUT } from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { composed, disposeWarpFixtures, git, GRAPH, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';
import { directoryRoots } from '../../helpers/selectionDirectoryFixtures.ts';
import { appendChains, copyOf, disposeWriterChainSeeds, poolOf } from '../../helpers/WriterChainSeed.ts';

const HEAD = ConeBasisHead.forLane(GRAPH);
const ARCHIVE = `refs/warp-recovery/${GRAPH}/cone-head`;
const RETAINED_ARCHIVE = `refs/warp-recovery/${GRAPH}/cone-retained`;
const LAYOUT_7 = 'git-warp cone record trie\nlayout 7: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'selection directories in content-defined leaves of 16 entries on average under a root\n';
const INTERRUPTED = new Error('interrupted before publishing the rebuilt cone head');

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
  await disposeWriterChainSeeds();
});

/** Uses the same Git record store and patch feed as a normal lane advance. */
async function withCone<T>(path: string, read: (basis: ConeLaneBasis, store: GitConeRecordStoreAdapter) => Promise<T>): Promise<T> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const gitPorts = resolveConeWrites(storage);
    const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
      timelineName: GRAPH, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
    });
    try {
      const store = new GitConeRecordStoreAdapter({ history: gitPorts.history, codec: ports.codec, random: ports.random });
      const feed = new GitConePatchFeedAdapter({ history: gitPorts.history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec });
      return await read(ConeLaneBasis.ofLane({ lane: GRAPH, store, feed }), store);
    } finally {
      await services.materializations.close();
    }
  } finally {
    await storage.close();
  }
}

async function advance(lane: ConeLaneBasis): Promise<ConeBasis> {
  const basis = await lane.advance();
  expect(basis).toBeInstanceOf(ConeBasis);
  if (!(basis instanceof ConeBasis)) {
    throw new Error('the lane did not reconstruct a cone basis');
  }
  return basis;
}

async function replaceLayoutMarker(path: string): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const entries = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\tlayout'));
    const marker = await history.writeBlob(LAYOUT_7);
    const legacyHead = await history.writeTree([...entries, `100644 blob ${marker}\tlayout`]);
    await history.updateRef(HEAD.ref(), legacyHead);
    return legacyHead;
  } finally {
    await storage.close();
  }
}

function target(path: string, ref: string): string {
  return git(path, ['for-each-ref', '--format=%(objectname)', ref]);
}

function evidenceRefs(path: string): string[] {
  return git(path, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${GRAPH}/`]).split('\n')
    .filter((entry) => !entry.startsWith(`${HEAD.ref()} `));
}

/** Execute the published transaction on this disposable copy. */
async function archiveDerivedHead(path: string): Promise<void> {
  const operations = await readFile(new URL('../../../docs/operations/README.md', import.meta.url), 'utf8');
  const block = /<!-- cone-layout-8-archive-head -->\n```bash\n([\s\S]+?)\n```/.exec(operations)?.[1];
  if (block === undefined) {
    throw new Error('the operator instructions must provide the exact archive transaction');
  }
  const command = `REHEARSAL=$1\nLANE=$2\n${block}`;
  execFileSync('bash', ['-c', command, 'cone-layout-8-archive-head', path, GRAPH], { cwd: path });
}

async function resolveReceiptCore(path: string, coordinate: ObservationCoordinate): Promise<Uint8Array> {
  const writes = await composed(path);
  try {
    const observation = await (await writes.openCustody()).resolve(coordinate);
    if (!(observation instanceof ResolvedObservation)) {
      throw new Error('the write coordinate did not resolve to its retained evidence');
    }
    return observation.core();
  } finally {
    await writes.close();
  }
}

it('rebuilds an unsupported lane head from real writer history while keeping evidence through interruption (#1347 D2)', async () => {
  const source = await repository();
  const warp = await open(source);
  const written = retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'source' }),
    intent.node.add({ subject: 'target' }),
    intent.edge.add({ from: 'source', to: 'target', label: 'links' }),
  ]));
  const coordinate = ObservationCoordinate.parse(written.coordinate.toString());
  if (coordinate === null) {
    throw new Error('expected a real retained coordinate');
  }
  await warp.close();
  const seed = await withCone(source, async (lane) => {
    await lane.capture();
    const basis = await advance(lane);
    const logical = await lane.reader.neighbourhoodRecords(basis.root, 'source');
    const [dot] = logical.node.addDots;
    if (dot === undefined) {
      throw new Error('expected the source node add dot');
    }
    return { basis, logical, ordinal: GraphOrdinal.fromDot('node', Dot.decode(dot)) };
  });
  expect(seed.logical.edges.map(({ to, label }) => ({ to, label }))).toEqual([{ to: 'target', label: 'links' }]);
  const priorCore = await resolveReceiptCore(source, coordinate);
  const priorEvidence = evidenceRefs(source);
  const retainedTarget = target(source, buildConeRetainedRef(GRAPH));
  expect(retainedTarget).toMatch(/^[0-9a-f]+$/);
  const legacyHead = await replaceLayoutMarker(source);
  const legacyPin = new RetainedGraphManifest({ layout: LAYOUT_7, geometry: OrdinalGeometry.dotPages(), basis: seed.basis }).pin(seed.ordinal);
  const sameLayoutPin = new RetainedGraphManifest({ layout: CONE_TRIE_LAYOUT, geometry: OrdinalGeometry.dotPages(), basis: seed.basis }).pin(seed.ordinal);
  const first = await copyOf(source);
  const second = await copyOf(source);

  await expect(withCone(first, advance)).rejects.toMatchObject({
    code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { layout: LAYOUT_7, ref: HEAD.ref() },
  });
  await archiveDerivedHead(first);
  await archiveDerivedHead(second);

  const publish = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'publishBasis').mockRejectedValueOnce(INTERRUPTED);
  try {
    await expect(withCone(first, advance)).rejects.toBe(INTERRUPTED);
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    publish.mockRestore();
  }
  expect(target(first, HEAD.ref())).toBe('');
  expect(evidenceRefs(first)).toEqual(priorEvidence);
  expect(target(first, ARCHIVE), 'the interrupted copy must still pin the original derived head as evidence').toBe(legacyHead);
  expect(target(first, RETAINED_ARCHIVE)).toBe(retainedTarget);

  const roots: string[] = [];
  for (const path of [first, second]) {
    roots.push(await withCone(path, async (lane, store) => {
      const rebuilt = await advance(lane);
      const logical = await lane.reader.neighbourhoodRecords(rebuilt.root, 'source');
      expect(logical).toEqual(seed.logical);
      const manifest = new RetainedGraphManifest({ layout: store.recordLayout(), geometry: OrdinalGeometry.dotPages(), basis: rebuilt });
      const resolver = new OrdinalAddressResolver(store);
      const addressed = await resolver.resolvePinned(manifest, sameLayoutPin);
      expect(addressed.record.equals(logical.node.key())).toBe(true);
      await expect(resolver.resolvePinned(manifest, legacyPin)).rejects.toMatchObject({ code: 'E_RETAINED_MANIFEST_MISMATCH' });
      return rebuilt.root.revision();
    }));
    expect(git(path, ['cat-file', 'blob', `${HEAD.ref()}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
    expect(target(path, ARCHIVE)).toBe(legacyHead);
    expect(target(path, RETAINED_ARCHIVE)).toBe(retainedTarget);
    expect(evidenceRefs(path)).toEqual(priorEvidence);
    expect(await resolveReceiptCore(path, coordinate)).toEqual(priorCore);
  }
  expect(roots).toEqual([seed.basis.root.revision(), seed.basis.root.revision()]);
  expect(target(source, HEAD.ref())).toBe(legacyHead);
  expect(evidenceRefs(source)).toEqual(priorEvidence);
}, 60_000);

it('publishes the same Git records tree after opposite join orders cross a directory bucket boundary (#1347)', async () => {
  const seed = await repository();
  const warp = await open(seed);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'seed' })));
  await warp.close();

  const source = await copyOf(seed);
  const writers = poolOf(32);
  await appendChains(source, writers);
  const [hash, ordinal] = directoryRoots({ index: SelectionIndex.liveness(), set: 'node' });
  const first = writers.slice(0, 16);
  const second = writers.slice(16);
  const roots: string[] = [];

  for (const order of [[first, second], [second, first]]) {
    const replica = await copyOf(seed);
    for (const group of order) {
      const refs = group.map((writer) => buildWriterRef(GRAPH, writer));
      git(replica, ['fetch', '--quiet', '--no-tags', source, ...refs.map((ref) => `${ref}:${ref}`)]);
      await withCone(replica, advance);
    }
    await withCone(replica, async (lane, store) => {
      const basis = await advance(lane);
      const snapshot = await store.readRecords(basis.root, [hash.key(), ordinal.key()]);
      for (const address of [hash, ordinal]) {
        const record = snapshot.get(address.key());
        expect(record).toBeInstanceOf(SelectionDirectoryBranch);
        if (!(record instanceof SelectionDirectoryBranch)) {
          throw new Error('the replica did not cross the directory bucket capacity');
        }
        expect(record.chunkCount).toBe(33);
      }
    });
    roots.push(git(replica, ['rev-parse', `${HEAD.ref()}:records`]));
  }

  expect(new Set(roots).size).toBe(1);
}, 60_000);
