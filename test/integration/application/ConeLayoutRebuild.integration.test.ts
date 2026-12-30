import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { GitStorage, ObserverIdentity, Optic, Purpose, WarpAccessDenied } from '../../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveConeWrites, resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalAddressResolver from '../../helpers/retained/OrdinalAddressResolver.ts';
import PresenceSelectionReader from '../../helpers/retained/PresenceSelectionReader.ts';
import OrdinalBitmapBlock from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../../src/domain/retained/OrdinalGeometry.ts';
import RetainedGraphManifest from '../../../src/domain/retained/RetainedGraphManifest.ts';
import SelectionDirectoryBranch from '../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryLayout from '../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFold from '../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import FrontierDerivationService from '../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import WitnessedFrontierDerivation from '../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropSet from '../../../src/domain/types/ops/PropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import ConeConcurrency from '../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import { buildConeRetainedRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter, { CONE_TRIE_LAYOUT } from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { composed, disposeWarpFixtures, git, GRAPH, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';
import { LAYOUT_10_MARKER, LAYOUT_7_MARKER, LAYOUT_8_MARKER, LAYOUT_9_MARKER } from '../../helpers/coneLayoutMarkers.ts';
import { directoryRoots } from '../../helpers/selectionDirectoryFixtures.ts';
import { appendChains, copyOf, disposeWriterChainSeeds, poolOf } from '../../helpers/WriterChainSeed.ts';

const HEAD = ConeBasisHead.forLane(GRAPH);
const ARCHIVE = `refs/warp-recovery/${GRAPH}/cone-head`;
const RETAINED_ARCHIVE = `refs/warp-recovery/${GRAPH}/cone-retained`;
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
  assert(basis instanceof ConeBasis, 'the lane did not reconstruct a cone basis');
  return basis;
}

async function replaceLayoutMarker(path: string): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const entries = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\tlayout'));
    const marker = await history.writeBlob(LAYOUT_7_MARKER);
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

/** The published archive transaction, with `REHEARSAL` and `LANE` bound to its two arguments. */
async function archiveTransaction(): Promise<string> {
  const operations = await readFile(new URL('../../../docs/operations/README.md', import.meta.url), 'utf8');
  const block = /<!-- cone-layout-11-archive-head -->\n```bash\n([\s\S]+?)\n```/.exec(operations)?.[1];
  if (block === undefined) {
    throw new Error('the operator instructions must provide the exact archive transaction');
  }
  return `REHEARSAL=$1\nLANE=$2\n${block}`;
}

/** Execute the published transaction on this disposable copy. */
async function archiveDerivedHead(path: string): Promise<void> {
  execFileSync('bash', ['-c', await archiveTransaction(), 'cone-layout-11-archive-head', path, GRAPH], { cwd: path });
}

/** Runs the published transaction and returns its exit status and its own output, without the script text. */
async function attemptArchive(path: string): Promise<Readonly<{ status: number | null; stdout: string; stderr: string }>> {
  const run = spawnSync('bash', ['-c', await archiveTransaction(), 'cone-layout-11-archive-head', path, GRAPH], {
    cwd: path, encoding: 'utf8',
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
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
  const legacyPin = new RetainedGraphManifest({ layout: LAYOUT_7_MARKER, geometry: OrdinalGeometry.dotPages(), basis: seed.basis }).pin(seed.ordinal);
  const sameLayoutPin = new RetainedGraphManifest({ layout: CONE_TRIE_LAYOUT, geometry: OrdinalGeometry.dotPages(), basis: seed.basis }).pin(seed.ordinal);
  const first = await copyOf(source);
  const second = await copyOf(source);

  await expect(withCone(first, advance)).rejects.toMatchObject({
    code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { layout: LAYOUT_7_MARKER, ref: HEAD.ref() },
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
        assert(record instanceof SelectionDirectoryBranch, 'the replica did not cross the directory bucket capacity');
        expect(record.chunkCount).toBe(33);
      }
    });
    roots.push(git(replica, ['rev-parse', `${HEAD.ref()}:records`]));
  }

  expect(new Set(roots).size).toBe(1);
}, 60_000);

const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('todos', 'display', 1);

async function appendRawPatch(path: string, patch: Patch): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
      timelineName: GRAPH, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
    });
    try {
      const targetRef = buildWriterRef(GRAPH, patch.writer);
      const expectedHead = await resolveConeWrites(storage).history.readRef(targetRef);
      return (await services.patchJournal.appendPatch({
        patch, graph: GRAPH, writer: patch.writer, targetRef, expectedHead, parent: expectedHead, attachments: [],
      })).sha;
    } finally {
      await services.materializations.close();
    }
  } finally {
    await storage.close();
  }
}

async function withFeed<T>(path: string, read: (feed: GitConePatchFeedAdapter) => Promise<T>): Promise<T> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
      timelineName: GRAPH, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
    });
    try {
      return await read(new GitConePatchFeedAdapter({ history: resolveConeWrites(storage).history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec }));
    } finally {
      await services.materializations.close();
    }
  } finally {
    await storage.close();
  }
}

it('recovers a layout-7 head through the public Optic bounded read and keeps gapped-counter current-layout roots byte-identical across join, flush, and rebuild schedules (#1347 I-1, #1132)', async () => {
  const source = await repository();
  const writerWarp = await open(source);
  retained(await writerWarp.as('alice').execute([
    intent.node.add({ subject: 'source' }),
    intent.node.add({ subject: 'target' }),
    intent.edge.add({ from: 'source', to: 'target', label: 'links' }),
  ]));
  await writerWarp.close();
  await replaceLayoutMarker(source);

  const recovery = await copyOf(source);
  const blockedWarp = await open(recovery);
  const blockedObs = await Optic(blockedWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(blockedObs)).toEqual([]);
  const blockedReceipt = await blockedObs.receipt;
  expect(blockedReceipt.status).toBe('failed');
  expect(blockedReceipt.records).toBe(0);
  await blockedWarp.close();

  await archiveDerivedHead(recovery);
  const recoveredWarp = await open(recovery);
  const recoveredObs = await Optic(recoveredWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(recoveredObs)).toMatchObject([{ from: 'source', to: 'target', label: 'links', present: true }]);
  expect((await recoveredObs.receipt).status).toBe('completed');
  expect(git(recovery, ['cat-file', 'blob', `${HEAD.ref()}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  await recoveredWarp.close();

  const gappedSource = await repository();
  const gapWriters: ReadonlyArray<readonly [string, readonly number[]]> = [
    ['alice', [1, 70_000, 140_000]],
    ['bob', [5, 135_000, 270_000]],
    ['carol', [11, 200_000]],
    ['dave', [17, 265_000]],
  ];
  const tips = new Map<string, string>();
  for (const [writer, counters] of gapWriters) {
    let lamport = 0;
    for (const counter of counters) {
      lamport += 1;
      const node = `gap:${writer}:${String(counter)}`;
      const sha = await appendRawPatch(gappedSource, new Patch({
        writer, lamport, context: { [writer]: lamport },
        ops: [
          new NodeAdd(node, new Dot(writer, counter)),
          new EdgeAdd({ from: node, to: node, label: 'self', dot: new Dot(writer, counter + 1) }),
        ],
      }));
      tips.set(writer, sha);
    }
  }

  const narrow = new SelectionDirectoryLayout(2);
  const roots: string[] = [];
  for (const order of [[['alice', 'bob'], ['carol', 'dave']], [['carol', 'dave'], ['alice', 'bob']]]) {
    const replica = await copyOf(gappedSource);
    for (const group of order) {
      for (const writer of group) {
        const ref = buildWriterRef(GRAPH, writer);
        git(replica, ['update-ref', '-d', ref]);
      }
    }
    for (let step = 0; step < order.length; step += 1) {
      const group = order[step] ?? [];
      const refs = group.map((writer) => buildWriterRef(GRAPH, writer));
      git(replica, ['fetch', '--quiet', '--no-tags', gappedSource, ...refs.map((ref) => `${ref}:${ref}`)]);
      const warp = await open(replica, { selectionDirectoryBucketCapacity: 2 });
      const obs = await Optic(warp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('gap:alice:1').edgesAround().read();
      const readings = await Array.fromAsync(obs);
      expect((await obs.receipt).status).toBe('completed');
      if (step === order.length - 1) {
        expect(readings).toEqual(expect.arrayContaining([
          expect.objectContaining({ from: 'gap:alice:1', to: 'gap:alice:1', label: 'self', present: true }),
        ]));
      }
      await warp.close();
    }
    roots.push(git(replica, ['rev-parse', `${HEAD.ref()}:records`]));
  }

  const storage = await GitStorage.open({ cwd: gappedSource });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const gitPorts = resolveConeWrites(storage);
    const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
      timelineName: GRAPH, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
    });
    try {
      const store = new GitConeRecordStoreAdapter({ history: gitPorts.history, codec: ports.codec, random: ports.random, directory: narrow });
      const feed = new GitConePatchFeedAdapter({ history: gitPorts.history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec });
      for (const flushRecords of [1, 3]) {
        const session = new ConeFoldSession({ store, root: ConeRoot.empty(), flushRecords, source: { feed, lane: GRAPH }, directory: narrow });
        for (const [writer, toSha] of [...tips].sort()) {
          const range = await feed.patchesAfter(GRAPH, writer, { fromSha: null, toSha });
          assert('entries' in range, 'expected writer chain entries');
          for (const entry of range.entries) {
            expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
          }
        }
        roots.push((await session.commit()).revision());
      }
      const derived = await new FrontierDerivationService({ lane: GRAPH, store, feed, directory: narrow })
        .verifyWitnessedFrontier({ frontier: tips });
      assert(derived instanceof WitnessedFrontierDerivation, 'expected witnessed genesis derivation');
      roots.push(derived.derivation.root.revision());
    } finally {
      await services.materializations.close();
    }
  } finally {
    await storage.close();
  }

  expect(new Set(roots).size).toBe(1);
}, 60_000);

it('refuses a foreign-writer add dot over an existing materialized basis without mutating refs or custody (#1347, #1132)', async () => {
  const repo = await repository();
  const warp = await open(repo);
  const written = retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'keep' }),
    intent.node.add({ subject: 'peer' }),
    intent.edge.add({ from: 'keep', to: 'peer', label: 'links' }),
  ]));
  const coordinate = ObservationCoordinate.parse(written.coordinate.toString());
  assert(coordinate !== null, 'expected retained write coordinate');
  await warp.close();

  await withCone(repo, async (lane) => { await lane.capture(); });
  const headBefore = target(repo, HEAD.ref());
  const retainedBefore = target(repo, buildConeRetainedRef(GRAPH));
  const coreBefore = await resolveReceiptCore(repo, coordinate);
  const forgedSha = await appendRawPatch(repo, new Patch({
    writer: 'bob', lamport: 1, context: { bob: 1 },
    ops: [new NodeAdd('forged:node', new Dot('alice', 99))],
  }));
  const evidenceWithForged = evidenceRefs(repo);

  await expect(withCone(repo, (lane) => lane.advance())).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
  await expect(withCone(repo, (lane) => lane.acquireCurrentObservation())).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
  await withCone(repo, async (_lane, store) => {
    const storage = await GitStorage.open({ cwd: repo });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const gitPorts = resolveConeWrites(storage);
      const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
        timelineName: GRAPH, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
      });
      try {
        const feed = new GitConePatchFeedAdapter({ history: gitPorts.history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec });
        const aliceTip = git(repo, ['rev-parse', buildWriterRef(GRAPH, 'alice')]);
        await expect(new FrontierDerivationService({ lane: GRAPH, store, feed })
          .verifyWitnessedFrontier({ frontier: new Map([['alice', aliceTip], ['bob', forgedSha]]) }))
          .rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
      } finally {
        await services.materializations.close();
      }
    } finally {
      await storage.close();
    }
  });

  expect(target(repo, HEAD.ref())).toBe(headBefore);
  expect(target(repo, buildConeRetainedRef(GRAPH))).toBe(retainedBefore);
  expect(evidenceRefs(repo)).toEqual(evidenceWithForged);
  expect(await resolveReceiptCore(repo, coordinate)).toEqual(coreBefore);
}, 60_000);

/** Rewrites the lane head without its `witness` blob, as `main` wrote a basis tree before #1501. */
async function removeWitnessEntry(path: string): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const entries = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\twitness'));
    const witnessless = await history.writeTree(entries);
    await history.updateRef(HEAD.ref(), witnessless);
    return witnessless;
  } finally {
    await storage.close();
  }
}

it('recovers an epoch-bearing current-layout head without a witness blob through the published archive transaction (#1501)', async () => {
  const source = await repository();
  const writerWarp = await open(source);
  retained(await writerWarp.as('alice').execute([
    intent.node.add({ subject: 'source' }),
    intent.node.add({ subject: 'target' }),
    intent.edge.add({ from: 'source', to: 'target', label: 'links' }),
  ]));
  await writerWarp.close();
  const healthy = await copyOf(source);
  const witnessless = await removeWitnessEntry(source);
  expect(git(source, ['cat-file', 'blob', `${witnessless}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());

  const recovery = await copyOf(source);
  const blockedWarp = await open(recovery);
  const blockedObs = await Optic(blockedWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(blockedObs)).toEqual([]);
  expect((await blockedObs.receipt).status).toBe('failed');
  await blockedWarp.close();
  expect(target(recovery, HEAD.ref())).toBe(witnessless);

  await archiveDerivedHead(recovery);
  expect(target(recovery, ARCHIVE)).toBe(witnessless);
  const recoveredWarp = await open(recovery);
  const recoveredObs = await Optic(recoveredWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(recoveredObs)).toMatchObject([{ from: 'source', to: 'target', label: 'links', present: true }]);
  expect((await recoveredObs.receipt).status).toBe('completed');
  await recoveredWarp.close();
  expect(git(recovery, ['cat-file', 'blob', `${HEAD.ref()}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  expect(git(recovery, ['cat-file', '-t', `${HEAD.ref()}:witness`])).toBe('blob');
  expect(git(recovery, ['rev-parse', `${HEAD.ref()}:records`])).toBe(git(recovery, ['rev-parse', `${witnessless}:records`]));

  // The guard still refuses a current head (epoch and witness blob). `healthy` has no recovery ref, so
  // only the guard can stop the transaction; the refusal is read from the exit status and the guard's own stderr.
  const healthyHead = target(healthy, HEAD.ref());
  expect(git(healthy, ['cat-file', '-t', `${healthyHead}:witness`])).toBe('blob');
  expect(git(healthy, ['cat-file', 'blob', `${healthyHead}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  expect(git(healthy, ['for-each-ref', 'refs/warp-recovery/'])).toBe('');
  const refused = await attemptArchive(healthy);
  expect(refused.status).toBe(1);
  expect(refused.stdout).toBe('');
  expect(refused.stderr).toBe(`Refusing to archive ${HEAD.ref()}: the head is not layout 6/7/8/9/10, pre-epoch layout 11, or layout 11 without a witness blob\n`);
  expect(target(healthy, HEAD.ref())).toBe(healthyHead);
  expect(git(healthy, ['for-each-ref', 'refs/warp-recovery/'])).toBe('');
}, 120_000);

/**
 * Rewrites the lane head as layout 8 wrote it (#1347, #1501): the layout-8
 * marker with the admission epoch, the witness blob, and a records tree
 * with no edge posting directory `p`.
 */
async function replaceWithLayoutEight(path: string): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const kept = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\tlayout') && !entry.endsWith('\trecords'));
    const families = git(path, ['ls-tree', `${HEAD.ref()}:records`]).split('\n');
    expect(families.some((entry) => entry.endsWith('\tp'))).toBe(true);
    const records = await history.writeTree(families.filter((entry) => !entry.endsWith('\tp')));
    const marker = await history.writeBlob(LAYOUT_8_MARKER);
    const layoutEight = await history.writeTree([...kept, `100644 blob ${marker}\tlayout`, `040000 tree ${records}\trecords`]);
    await history.updateRef(HEAD.ref(), layoutEight);
    return layoutEight;
  } finally {
    await storage.close();
  }
}

it('refuses a complete layout-8 head, which has no edge posting lists, and rebuilds it once through the published archive transaction (#1437)', async () => {
  const source = await repository();
  const writerWarp = await open(source);
  retained(await writerWarp.as('alice').execute([
    intent.node.add({ subject: 'source' }),
    intent.node.add({ subject: 'target' }),
    intent.edge.add({ from: 'source', to: 'target', label: 'links' }),
  ]));
  await writerWarp.close();
  const currentRecords = git(source, ['rev-parse', `${HEAD.ref()}:records`]);
  const layoutEight = await replaceWithLayoutEight(source);
  expect(git(source, ['cat-file', 'blob', `${layoutEight}:layout`])).toMatch(/^git-warp cone record trie\nlayout 8: [^\n]+ordered chunk traversal\nadmission add-dot-ownership\/1$/u);
  expect(git(source, ['cat-file', '-t', `${layoutEight}:witness`])).toBe('blob');
  const evidence = evidenceRefs(source);

  const blockedWarp = await open(source);
  const blockedObs = await Optic(blockedWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(blockedObs)).toEqual([]);
  expect((await blockedObs.receipt).status).toBe('failed');
  await blockedWarp.close();
  await expect(withCone(source, advance)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { ref: HEAD.ref() } });
  // No read or write rebuilds the head by itself.
  expect(target(source, HEAD.ref())).toBe(layoutEight);

  await archiveDerivedHead(source);
  expect(target(source, ARCHIVE)).toBe(layoutEight);
  const recoveredWarp = await open(source);
  const recoveredObs = await Optic(recoveredWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(recoveredObs)).toMatchObject([{ from: 'source', to: 'target', label: 'links', present: true }]);
  expect((await recoveredObs.receipt).status).toBe('completed');
  await recoveredWarp.close();

  // One rebuild from the writer chains gives the records that a current fold wrote, posting lists included.
  const rebuiltHead = target(source, HEAD.ref());
  expect(git(source, ['cat-file', 'blob', `${rebuiltHead}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  expect(git(source, ['rev-parse', `${rebuiltHead}:records`])).toBe(currentRecords);
  expect(git(source, ['ls-tree', '--name-only', `${rebuiltHead}:records`]).split('\n')).toContain('p');
  expect(evidenceRefs(source)).toEqual(evidence);
  const againWarp = await open(source);
  const againObs = await Optic(againWarp.forObserver(OBSERVER)).forPurpose(PURPOSE).node('source').edgesAround().read();
  expect(await Array.fromAsync(againObs)).toHaveLength(1);
  await againWarp.close();
  expect(target(source, HEAD.ref())).toBe(rebuiltHead);
}, 120_000);

const RECORD_CODEC = new ConeRecordCborCodec(new CborCodec());
const PRESENCE_ROOTS: ReadonlySet<string> = new Set((['node', 'edge'] as const)
  .flatMap((set) => directoryRoots({ index: SelectionIndex.content(), set })).map((address) => address.key().toString()));

/** True for a record that no layout before 10 writes: a presence block or a record of a shared presence directory. */
function isPresenceEntry(path: string, entry: string): boolean {
  const oid = entry.split('\t')[0]?.split(' ')[2] ?? '';
  const record = RECORD_CODEC.decode(new Uint8Array(execFileSync('git', ['cat-file', 'blob', oid], { cwd: path })));
  return record instanceof OrdinalBitmapBlock ? record.index.isPresence() : PRESENCE_ROOTS.has(record.key().toString());
}

/**
 * Rewrites the lane head as layout 9 wrote it (#1437): the layout-9 marker
 * with the admission epoch, the witness blob, and a records tree that has
 * every record except the presence blocks and the shared presence directories.
 */
async function replaceWithLayoutNine(path: string): Promise<string> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const kept = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\tlayout') && !entry.endsWith('\trecords'));
    const families = git(path, ['ls-tree', `${HEAD.ref()}:records`]).split('\n');
    const selection = git(path, ['ls-tree', `${HEAD.ref()}:records/s`]).split('\n');
    const withoutPresence = selection.filter((entry) => !isPresenceEntry(path, entry));
    // Node: two keys, byte content and a pair of directory roots; the edge has no property.
    expect(selection.length - withoutPresence.length).toBeGreaterThanOrEqual(5);
    const plane = await history.writeTree(withoutPresence);
    const records = await history.writeTree([...families.filter((entry) => !entry.endsWith('\ts')), `040000 tree ${plane}\ts`]);
    const marker = await history.writeBlob(LAYOUT_9_MARKER);
    const layoutNine = await history.writeTree([...kept, `100644 blob ${marker}\tlayout`, `040000 tree ${records}\trecords`]);
    await history.updateRef(HEAD.ref(), layoutNine);
    return layoutNine;
  } finally {
    await storage.close();
  }
}

it('refuses a complete layout-9 head, which has no presence blocks, and rebuilds the same records after an interrupted recovery (#1293)', async () => {
  const source = await repository();
  const warp = await open(source);
  const alice = warp.as('alice');
  const content = await alice.stage('hello', { mime: 'text/plain' });
  assert(!(content instanceof WarpAccessDenied), 'expected staged content');
  const written = retained(await alice.execute([
    intent.node.add({ subject: 'source' }),
    intent.node.add({ subject: 'target' }),
    intent.edge.add({ from: 'source', to: 'target', label: 'links' }),
    intent.property.set({ subject: 'source', key: 'title', value: 'one' }),
    intent.node.attachContent({ subject: 'source', content }),
  ]));
  const coordinate = ObservationCoordinate.parse(written.coordinate.toString());
  assert(coordinate !== null, 'expected a retained write coordinate');
  await warp.close();
  await withCone(source, async (lane) => { await lane.capture(); });
  const currentRecords = git(source, ['rev-parse', `${HEAD.ref()}:records`]);
  const layoutNine = await replaceWithLayoutNine(source);
  const strandRef = `refs/warp/${GRAPH}/cone/strands/s1/head`;
  git(source, ['update-ref', strandRef, layoutNine]);
  expect(git(source, ['rev-parse', `${layoutNine}:records`])).not.toBe(currentRecords);
  const evidence = evidenceRefs(source);
  const writer = target(source, buildWriterRef(GRAPH, 'alice'));
  const retainedTarget = target(source, buildConeRetainedRef(GRAPH));
  const core = await resolveReceiptCore(source, coordinate);

  await expect(withCone(source, advance)).rejects.toMatchObject({
    code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { ref: HEAD.ref(), layout: LAYOUT_9_MARKER },
  });
  expect(target(source, HEAD.ref())).toBe(layoutNine);

  await archiveDerivedHead(source);
  const publish = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'publishBasis').mockRejectedValueOnce(INTERRUPTED);
  try {
    await expect(withCone(source, advance)).rejects.toBe(INTERRUPTED);
  } finally {
    publish.mockRestore();
  }
  expect(target(source, HEAD.ref())).toBe('');
  expect(target(source, ARCHIVE)).toBe(layoutNine);

  // The repeated fold gives the records that the uninterrupted folds wrote, presence records included.
  await withCone(source, async (lane, store) => {
    const basis = await advance(lane);
    const reader = new PresenceSelectionReader(store);
    for (const index of [SelectionIndex.property('title'), SelectionIndex.content()]) {
      expect((await reader.select(basis.root, 'node', index)).owners).toEqual(['source']);
    }
  });
  expect(git(source, ['cat-file', 'blob', `${HEAD.ref()}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  expect(git(source, ['rev-parse', `${HEAD.ref()}:records`])).toBe(currentRecords);
  expect(evidenceRefs(source)).toEqual(evidence);
  expect(target(source, buildWriterRef(GRAPH, 'alice'))).toBe(writer);
  expect(target(source, RETAINED_ARCHIVE)).toBe(retainedTarget);
  expect(target(source, strandRef)).toBe(layoutNine);
  expect(target(source, `refs/warp-recovery/${GRAPH}/cone-strands/s1/head`)).toBe(layoutNine);
  expect(await resolveReceiptCore(source, coordinate)).toEqual(core);
}, 120_000);

/**
 * Rewrites the lane head as a build before #1669 wrote it: the layout-10
 * marker, and a record of `node` without its overruled clears.
 */
async function replaceWithLayoutTen(path: string, node: string): Promise<string> {
  const root = await withCone(path, async (_lane, store) => {
    const stored = await store.readBasis(HEAD);
    assert(stored !== null, 'expected a published head');
    const key = ConeRecordKey.forNode(node);
    const record = (await store.readRecords(stored.basis.root, [key])).get(key);
    assert(record instanceof ConeNodeRecord, 'expected the node record');
    expect(record.concurrency.allOverruledClears.size).toBe(1);
    const { registers, lifecycle } = record.concurrency;
    return (await store.writeRecords(stored.basis.root, [record.withConcurrency(new ConeConcurrency({ registers, lifecycle }))])).revision();
  });
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { history } = resolveConeWrites(storage);
    const kept = git(path, ['ls-tree', HEAD.ref()]).split('\n').filter((entry) => !entry.endsWith('\tlayout') && !entry.endsWith('\trecords'));
    const marker = await history.writeBlob(LAYOUT_10_MARKER);
    const layoutTen = await history.writeTree([...kept, `100644 blob ${marker}\tlayout`, `040000 tree ${root}\trecords`]);
    await history.updateRef(HEAD.ref(), layoutTen);
    return layoutTen;
  } finally {
    await storage.close();
  }
}

/** The patches that the last property write of `writer` names as its previous events. */
async function linkOf(path: string, writer: string): Promise<readonly string[]> {
  return await withFeed(path, async (feed) => {
    const range = await feed.patchesAfter(GRAPH, writer, { fromSha: null, toSha: git(path, ['rev-parse', buildWriterRef(GRAPH, writer)]) });
    assert('entries' in range, 'expected writer chain entries');
    const [set] = range.entries.at(-1)?.patch.ops ?? [];
    assert((set instanceof NodePropSet || set instanceof PropSet) && set.previous !== undefined, 'expected a property write with a link');
    return set.previous.map((event) => event.patchSha);
  });
}

it('refuses a layout-10 head, which lost an overruled clear, and names that clear in the first write after the rebuild (#1678)', async () => {
  const source = await repository();
  const seeded = await open(source);
  retained(await seeded.as('alice').execute(intent.node.add({ subject: 'x' })));
  await seeded.close();
  // Two writers that did not see each other: the set wins in event order, so it overrules the clear.
  const cleared = await appendRawPatch(source, new Patch({ writer: 'bob', lamport: 2, context: {}, ops: [new PropertyClear('x', 'k')] }));
  const winner = await appendRawPatch(source, new Patch({ writer: 'carol', lamport: 3, context: {}, ops: [new NodePropSet('x', 'k', 'won')] }));
  await withCone(source, advance);
  const currentRecords = git(source, ['rev-parse', `${HEAD.ref()}:records`]);
  const layoutTen = await replaceWithLayoutTen(source, 'x');
  expect(git(source, ['rev-parse', `${layoutTen}:records`])).not.toBe(currentRecords);
  const evidence = evidenceRefs(source);

  // The old head serves no read and no write, and neither of them rebuilds it.
  const blocked = await open(source);
  const refused = await Optic(blocked.forObserver(OBSERVER)).forPurpose(PURPOSE).node('x').read();
  await expect(Array.fromAsync(refused)).resolves.toEqual([]);
  expect((await refused.receipt).status).toBe('failed');
  await expect(blocked.as('dana').execute(intent.property.set({ subject: 'x', key: 'k', value: 'next' }))).rejects.toMatchObject({
    code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { ref: HEAD.ref(), layout: LAYOUT_10_MARKER },
  });
  await blocked.close();
  expect(target(source, HEAD.ref())).toBe(layoutTen);
  // The refused write published nothing. It only reserved numbers for its writer.
  expect(evidenceRefs(source).filter((entry) => !entry.includes('/allocation/dana '))).toEqual(evidence);

  await archiveDerivedHead(source);
  expect(target(source, ARCHIVE)).toBe(layoutTen);
  const recovered = await open(source);
  retained(await recovered.as('dana').execute(intent.property.set({ subject: 'x', key: 'k', value: 'next' })));
  await recovered.close();
  expect(git(source, ['cat-file', 'blob', `${HEAD.ref()}:layout`])).toBe(CONE_TRIE_LAYOUT.trimEnd());
  expect([...await linkOf(source, 'dana')].sort()).toEqual([cleared, winner].sort());
}, 120_000);
