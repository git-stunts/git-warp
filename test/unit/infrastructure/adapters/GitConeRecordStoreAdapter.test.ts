import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import { GitPlumbingError, GitRepositoryLockedError } from '@git-stunts/plumbing/errors';
import ConeRecordError from '../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import MessageCodecError from '../../../../src/domain/errors/MessageCodecError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeEdgeRecord from '../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import ConeFrontier from '../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeNodeRecord from '../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeOwnedReferenceMark from '../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRecordKey from '../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../src/domain/services/cone/ConeWriterPosition.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import GitConeRecordStoreAdapter, { CONE_RETAINED_BASES, CONE_TRIE_LAYOUT } from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { CONE_TRIE_BUCKET_RECORDS } from '../../../../src/infrastructure/adapters/GitConeRecordTrie.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec, MAX_CBOR_DECODE_BYTES } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeBasisHead from '../../../../src/domain/services/cone/ConeBasisHead.ts';
import StoredConeBasis from '../../../../src/domain/services/cone/StoredConeBasis.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';
import { LAYOUT_10_GEOMETRY, LAYOUT_10_MARKER, LAYOUT_9_GEOMETRY, LAYOUT_9_MARKER } from '../../../helpers/coneLayoutMarkers.ts';
import SelectionDirectoryBucket from '../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import { chunkOf, directoryRoots, entryOfChunk } from '../../../helpers/selectionDirectoryFixtures.ts';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';

const LANE = 'events';
const ARCHIVE_FIRST_GUIDANCE = /^(?!.*\bdelete\b).*archive-first cone layout recovery procedure/u;

/** The envelope plumbing's own classifier throws when a Git command meets a held lock file. */
function locked(): GitRepositoryLockedError {
  return new GitRepositoryLockedError('Git command failed: repository is locked', 'ExecutionOrchestrator.orchestrate', {
    code: 128, stderr: "fatal: cannot lock ref 'refs/warp/events/cone/head': Unable to create 'refs/warp/events/cone/head.lock': File exists.",
  });
}
const HEAD_OF_LANE = ConeBasisHead.forLane(LANE);
const HEAD = `refs/warp/${LANE}/cone/head`;
const directories: string[] = [];
const histories: GitTimelineHistoryAdapter[] = [];

afterEach(async () => {
  for (const history of histories.splice(0)) {
    await history.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture(codec = new CborCodec()) {
  const directory = await mkdtemp(join(tmpdir(), 'cone-store-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  histories.push(history);
  return { plumbing, history, directory, store: new GitConeRecordStoreAdapter({ history, codec, random: new SequenceRandomPort() }) };
}

/** A node record whose `degree + 1` add dots tell its versions apart. */
const node = (id: string, degree = 0): ConeNodeRecord => new ConeNodeRecord({
  ...ConeNodeRecord.empty(id).fields(),
  addDots: new Set(Array.from({ length: degree + 1 }, (_unused, index) => `w1:${String(index + 1)}`)),
});

const nodes = (count: number, prefix = 'n'): ConeNodeRecord[] => Array.from({ length: count }, (_unused, index) => node(`${prefix}${index}`));

/** Every path of the trie under `root`, trees included, with its object id. */
async function listing(plumbing: Plumbing, root: ConeRoot): Promise<Map<string, string>> {
  const output = await plumbing.execute({ args: ['ls-tree', '-r', '-t', root.revision()] });
  return new Map(output.trim().split('\n').map((line) => {
    const [meta = '', path = ''] = line.split('\t');
    return [path, meta.split(' ')[2] ?? ''];
  }));
}

/** The trie path of `key`'s record blob under `root`. */
async function pathOf(plumbing: Plumbing, root: ConeRoot, key: ConeRecordKey): Promise<string> {
  const found = [...(await listing(plumbing, root)).keys()].find((path) => path.endsWith(`/${key.route}`));
  if (found === undefined) {
    throw new Error(`no record ${key.toString()}`);
  }
  return found;
}

describe('GitConeRecordStoreAdapter', () => {
  it('walks one witness family and completes an absent family without opening a blob', async () => {
    const { store, history } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const blobs = vi.spyOn(history, 'readBlob');
    const charge = vi.fn(() => true);
    expect(await store.walkFamily(ConeRoot.empty(), 'node', charge).next()).toEqual({ done: true, value: 'complete' });
    expect(charge).not.toHaveBeenCalled();
    expect(await store.walkFamily(root, 'edge', charge).next()).toEqual({ done: true, value: 'complete' });
    expect(blobs).not.toHaveBeenCalled();
    const nodes = store.walkFamily(root, 'node', charge);
    expect(await nodes.next()).toEqual({ done: false, value: node('a') });
    expect(await nodes.next()).toEqual({ done: true, value: 'complete' });
    expect(blobs).toHaveBeenCalledOnce();
  });

  it.each([0, 1, 2])('stops the witness walk before the first uncharged read with %i units', async allowance => {
    const { store, history } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const trees = vi.spyOn(history, 'readTreeObjectEntries');
    const blobs = vi.spyOn(history, 'readBlob');
    let spent = 0;
    const walk = store.walkFamily(root, 'node', () => spent++ < allowance);
    expect(await walk.next()).toEqual({ done: true, value: 'exhausted' });
    expect(trees).toHaveBeenCalledTimes(allowance);
    expect(blobs).not.toHaveBeenCalled();
  });

  it.each(['family', 'route'])('refuses a real record stored at the wrong witness %s', async mismatch => {
    const { store, history, plumbing } = await fixture();
    const original = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const blob = (await plumbing.execute({ args: ['rev-parse', original.revision() + ':' + await pathOf(plumbing, original, node('a').key())] })).trim();
    const route = node(mismatch === 'route' ? 'b' : 'a').key().route;
    const directory = await history.writeTree([`100644 blob ${blob}\t${route}`]);
    const family = mismatch === 'family' ? 'edge' : 'node';
    const root = ConeRoot.at(await history.writeTree([`040000 tree ${directory}\t${family === 'edge' ? 'e' : 'n'}`]));
    await expect(store.walkFamily(root, family, () => true).next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('releases only the requesting inventory session ref when two sessions pin the same root', async () => {
    const { plumbing, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('item')]);
    const listPins = () => plumbing.execute({ args: ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/warp-local/read-sessions'] });
    const releaseFirst = await store.pinReadRoot(root);
    const first = (await listPins()).trim();
    expect(first).toMatch(new RegExp(`^refs/warp-local/read-sessions/[0-9a-f]{32} ${root.revision()}$`));
    const releaseSecond = await store.pinReadRoot(root);
    const both = (await listPins()).trim().split('\n');
    expect(both).toHaveLength(2);
    await releaseFirst();
    expect((await listPins()).trim().split('\n')).toEqual(both.filter(entry => entry !== first));
    await releaseSecond();
    expect((await listPins()).trim()).toBe('');
  });

  it('confirms release after Git deletes the inventory pin but its acknowledgement is lost', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('item')]);
    const release = await store.pinReadRoot(root);
    const execute = history.plumbing.execute.bind(history.plumbing);
    vi.spyOn(history.plumbing, 'execute').mockImplementationOnce(async options => {
      await execute(options);
      throw new Error('deletion acknowledgement lost');
    });
    await expect(release()).resolves.toBeUndefined();
    await expect(release()).resolves.toBeUndefined();
  });

  it('preserves the new target if an inventory pin changes before release', async () => {
    const { plumbing, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('first')]);
    const other = await store.writeRecords(ConeRoot.empty(), [node('second')]);
    const release = await store.pinReadRoot(root);
    const ref = (await plumbing.execute({ args: ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions'] })).trim();
    await plumbing.execute({ args: ['update-ref', ref, other.revision(), root.revision()] });
    await expect(release()).rejects.toThrow();
    expect((await plumbing.execute({ args: ['rev-parse', ref] })).trim()).toBe(other.revision());
  });

  it('preserves the original deletion error if checking the inventory pin also fails', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('first')]);
    const release = await store.pinReadRoot(root);
    const defect = new Error('failed to delete the inventory pin');
    vi.spyOn(history.plumbing, 'execute').mockRejectedValueOnce(defect);
    vi.spyOn(history, 'readRef').mockRejectedValueOnce(new Error('cannot check the ref'));
    await expect(release()).rejects.toBe(defect);
  });

  it('writes records into family tries keyed by route and reads them back', async () => {
    const { plumbing, store } = await fixture();
    const edge = ConeEdgeRecord.empty(encodeEdgeKey('a', 'b', 'l'));
    const withAdd = new ConeEdgeRecord({ edgeKey: edge.edgeKey, addDots: new Set(['w1:1']), tombstones: new Set(), birth: null, remove: null, props: new Map() });
    const root = await store.writeRecords(ConeRoot.empty(), [node('a'), node('b', 2), withAdd]);
    const snapshot = await store.readRecords(root, [
      ConeRecordKey.forNode('a'), ConeRecordKey.forNode('b'), ConeRecordKey.forEdge(edge.edgeKey),
      ConeRecordKey.forNode('missing'), ConeRecordKey.forDotPage('node', 'w1', 0), ConeRecordKey.forNode('a'),
    ]);
    expect(snapshot.node('a').equals(node('a'))).toBe(true);
    expect(snapshot.node('b').addDots.size).toBe(3);
    expect(snapshot.storedEdge(edge.edgeKey)?.isAlive()).toBe(true);
    expect(snapshot.records()).toHaveLength(3);
    const blobs = [...(await listing(plumbing, root)).keys()].filter((path) => /\/[0-9a-f]{64}$/u.test(path)).sort();
    expect(blobs).toEqual([
      `e/${ConeRecordKey.forEdge(edge.edgeKey).route}`, `n/${ConeRecordKey.forNode('a').route}`, `n/${ConeRecordKey.forNode('b').route}`,
    ].sort());
  });

  it('reads nothing from the empty root and writes nothing for no records', async () => {
    const { history, store } = await fixture();
    const reads = vi.spyOn(history, 'readTreeObjectEntries');
    expect((await store.readRecords(ConeRoot.empty(), [ConeRecordKey.forNode('a')])).records()).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    expect((await store.writeRecords(ConeRoot.empty(), [])).isEmpty()).toBe(true);
  });

  it('splits a full bucket into digit directories and keeps every record readable', async () => {
    const { plumbing, store } = await fixture();
    const first = await store.writeRecords(ConeRoot.empty(), nodes(CONE_TRIE_BUCKET_RECORDS));
    const flat = await listing(plumbing, first);
    expect([...flat.keys()].every((path) => path === 'n' || /^n\/[0-9a-f]{64}$/u.test(path))).toBe(true);
    const grown = await store.writeRecords(first, nodes(CONE_TRIE_BUCKET_RECORDS * 4, 'm'));
    const tree = [...(await listing(plumbing, grown)).keys()];
    expect(tree.some((path) => /^n\/[0-9a-f]$/u.test(path))).toBe(true);
    expect(tree.some((path) => /^n\/[0-9a-f]{64}$/u.test(path))).toBe(false);
    const all = [...nodes(CONE_TRIE_BUCKET_RECORDS), ...nodes(CONE_TRIE_BUCKET_RECORDS * 4, 'm')];
    expect((await store.readRecords(grown, all.map((record) => record.key()))).records()).toHaveLength(all.length);
  });

  it('builds the same trie whatever order and grouping the records arrive in', async () => {
    const { store } = await fixture();
    const all = nodes(CONE_TRIE_BUCKET_RECORDS * 20);
    const once = await store.writeRecords(ConeRoot.empty(), all);
    let stepwise = ConeRoot.empty();
    for (let index = all.length; index > 0; index -= 37) {
      stepwise = await store.writeRecords(stepwise, all.slice(Math.max(0, index - 37), index));
    }
    expect(stepwise.equals(once)).toBe(true);
    const replaced = await store.writeRecords(once, [node('n7', 3), node('n7', 4)]);
    expect((await store.readRecords(replaced, [ConeRecordKey.forNode('n7')])).node('n7').addDots.size).toBe(5);
  });

  it('rewrites only the directories on touched paths and shares every other subtree', async () => {
    const { plumbing, store } = await fixture();
    const before = await store.writeRecords(ConeRoot.empty(), nodes(CONE_TRIE_BUCKET_RECORDS * 20));
    const after = await store.writeRecords(before, [node('n3', 5)]);
    expect((await store.readRecords(after, [ConeRecordKey.forNode('n3')])).node('n3').addDots.size).toBe(6);
    expect((await store.readRecords(after, [ConeRecordKey.forNode('n7')])).node('n7').addDots.size).toBe(1);
    const [left, right] = [await listing(plumbing, before), await listing(plumbing, after)];
    const changed = [...right].filter(([path, oid]) => left.get(path) !== oid).map(([path]) => path);
    const touched = await pathOf(plumbing, after, ConeRecordKey.forNode('n3'));
    const prefixes = touched.split('/').map((_part, index, parts) => parts.slice(0, index + 1).join('/'));
    expect(changed.sort()).toEqual(prefixes.sort());
  });

  it('reads records without starting a Git process and writes them with one', async () => {
    const { plumbing, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), nodes(CONE_TRIE_BUCKET_RECORDS * 3));
    await store.readRecords(root, [ConeRecordKey.forNode('n0')]);
    const streams = vi.spyOn(plumbing, 'executeStream');
    const sessions = vi.spyOn(plumbing, 'openCatFileSession');
    const snapshot = await store.readRecords(root, nodes(40).map((record) => record.key()));
    expect(snapshot.records()).toHaveLength(40);
    expect(streams.mock.calls.length + sessions.mock.calls.length).toBe(0);
    await store.writeRecords(root, nodes(50, 'w'));
    expect(streams.mock.calls.map((call) => call[0].args[0])).toEqual(['fast-import']);
    expect(sessions).not.toHaveBeenCalled();
    streams.mockRestore();
    sessions.mockRestore();
  });

  it('refuses a record stored under another record path', async () => {
    const { history, plumbing, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const blob = (await plumbing.execute({ args: ['rev-parse', `${root.revision()}:${await pathOf(plumbing, root, ConeRecordKey.forNode('a'))}`] })).trim();
    const family = await history.writeTree([`100644 blob ${blob}\t${ConeRecordKey.forNode('b').route}`]);
    const forged = await history.writeTree([`040000 tree ${family}\tn`]);
    await expect(store.readRecords(ConeRoot.at(forged), [ConeRecordKey.forNode('b')])).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('refuses a records root holding anything but family directories', async () => {
    const { history, store } = await fixture();
    const stray = await history.writeTree([`100644 blob ${await history.writeBlob('stray')}\tn`]);
    await expect(store.readRecords(ConeRoot.at(stray), [ConeRecordKey.forNode('a')])).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    const unknown = await history.writeTree([`040000 tree ${await history.writeTree([`100644 blob ${await history.writeBlob('x')}\tx`])}\tx`]);
    await expect(store.writeRecords(ConeRoot.at(unknown), [node('a')])).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('publishes the basis head by compare-and-swap and reports a lost race', async () => {
    const { history, store } = await fixture();
    expect(await store.readBasis(HEAD_OF_LANE)).toBeNull();
    const frontier = ConeFrontier.empty().advanced('w1', new ConeWriterPosition('a'.repeat(40), 1));
    const emptyWitness = ConeBasisWitness.empty();
    const emptyBasis = new ConeBasis({ root: ConeRoot.empty(), frontier, ownedReferences: ConeOwnedReferenceMark.NONE, witness: emptyWitness });
    const emptyRoot = await store.publishBasis(HEAD_OF_LANE, emptyBasis, null);
    expect(emptyRoot).not.toBeNull();
    const reread = await store.readBasis(HEAD_OF_LANE);
    expect(reread?.basis.equals(emptyBasis)).toBe(true);
    expect(reread?.revision).toBe(await history.readRef(HEAD));
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const advancedBasis = new ConeBasis({ root, frontier, ownedReferences: ConeOwnedReferenceMark.NONE, witness: emptyWitness });
    const advanced = await store.publishBasis(HEAD_OF_LANE, advancedBasis, reread ?? null);
    expect(advanced?.basis.root.equals(root)).toBe(true);
    expect((await store.readBasis(HEAD_OF_LANE))?.basis.root.equals(root)).toBe(true);
    expect(await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), reread ?? null)).toBeNull();
    const same = await store.publishBasis(HEAD_OF_LANE, advancedBasis, advanced);
    expect(same?.revision).toBe(advanced?.revision);
  });

  it('marks every head with its layout and reads the marker once per adapter', async () => {
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const marker = await plumbing.execute({ args: ['cat-file', 'blob', `${published?.revision ?? ''}:layout`] });
    expect(CONE_TRIE_LAYOUT.startsWith(marker)).toBe(true);
    const blobs = vi.spyOn(history, 'readBlob');
    await store.readBasis(HEAD_OF_LANE);
    await store.readBasis(HEAD_OF_LANE);
    // One layout read, then one frontier + one witness read per basis read.
    expect(blobs).toHaveBeenCalledTimes(5);
  });

  it('roundtrips persisted witness metadata and refuses missing, non-blob, or corrupt witness entries (#1501)', async () => {
    const { history, plumbing, store } = await fixture();
    const frontier = ConeFrontier.empty().advanced('alice', new ConeWriterPosition('a'.repeat(40), 2));
    const witness = new ConeBasisWitness({
      witnessedClockCounters: new Map([['alice', 2]]),
      mintedMaxDots: new Map([['alice', 2]]),
      unresolvedDotClaims: [],
      unsatisfiedDotRequirements: [],
      unsatisfiedLamportRequirements: [],
    });
    const basis = new ConeBasis({ root: ConeRoot.empty(), frontier, ownedReferences: ConeOwnedReferenceMark.NONE, witness });
    const stored = await store.publishBasis(HEAD_OF_LANE, basis, null);
    const reread = await store.readBasis(HEAD_OF_LANE);
    expect(reread?.basis.equals(basis)).toBe(true);
    expect(reread?.basis.witness.equals(witness)).toBe(true);

    const frontierOid = (await plumbing.execute({ args: ['rev-parse', `${stored?.revision ?? ''}:frontier`] })).trim();
    const layoutOid = (await plumbing.execute({ args: ['rev-parse', `${stored?.revision ?? ''}:layout`] })).trim();
    // Missing witness entry on Layout-8 basis triggers DerivedBasisRebuildRequiredError.
    await history.updateRef(HEAD, await history.writeTree([
      `100644 blob ${frontierOid}\tfrontier`, `100644 blob ${layoutOid}\tlayout`,
    ]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    // Non-blob witness entry throws E_CONE_RECORD_CORRUPT.
    const emptyTree = await history.writeTree([]);
    await history.updateRef(HEAD, await history.writeTree([
      `100644 blob ${frontierOid}\tfrontier`, `100644 blob ${layoutOid}\tlayout`, `040000 tree ${emptyTree}\twitness`,
    ]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    // Corrupt witness blob throws E_CONE_RECORD_CORRUPT.
    const badWitness = await history.writeBlob('not-valid-cbor-witness');
    await history.updateRef(HEAD, await history.writeTree([
      `100644 blob ${frontierOid}\tfrontier`, `100644 blob ${layoutOid}\tlayout`, `100644 blob ${badWitness}\twitness`,
    ]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('refuses a head written for a different directory capacity', async () => {
    const { history, store } = await fixture();
    const narrow = new GitConeRecordStoreAdapter({
      history, codec: new CborCodec(), random: new SequenceRandomPort(), directory: new SelectionDirectoryLayout(2),
    });
    const published = await narrow.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    expect(published).toBeInstanceOf(StoredConeBasis);
    expect((await narrow.readBasis(HEAD_OF_LANE))?.revision).toBe(published?.revision);
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
  });

  it('refuses a pre-admission layout on live, retained, and strand cone bases before reading records', async () => {
    const { history, store } = await fixture();
    const current = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const entries = await history.readTreeObjectEntries(current?.revision ?? '');
    const frontierEntry = entries.find((entry) => entry.name === 'frontier');
    const preAdmissionLayout = CONE_TRIE_LAYOUT.replace(/admission [^\n]+\n$/u, '');
    expect(preAdmissionLayout).not.toBe(CONE_TRIE_LAYOUT);
    const legacyLayoutBlob = await history.writeBlob(preAdmissionLayout);
    const legacyBasisTree = await history.writeTree([
      `100644 blob ${frontierEntry?.oid ?? ''}\tfrontier`,
      `100644 blob ${legacyLayoutBlob}\tlayout`,
    ]);
    await history.updateRef(HEAD, legacyBasisTree);
    const strandId = 'a'.repeat(64);
    const strandBase = ConeBasisHead.forStrandBase(LANE, strandId);
    const strandHead = ConeBasisHead.forStrand(LANE, strandId);
    await history.updateRef(strandBase.ref(), legacyBasisTree);
    await history.updateRef(strandHead.ref(), legacyBasisTree);
    const retainedEntries = await history.writeTree([`040000 tree ${legacyBasisTree}\t000000000001-${legacyBasisTree}`]);
    await history.updateRef(`refs/warp/${LANE}/cone/retained`, await history.writeTree([`040000 tree ${retainedEntries}\tr`]));

    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await expect(store.readBasis(strandBase)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await expect(store.readBasis(strandHead)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await expect(store.readRetainedBases(LANE)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });

    // BP-F-2 (#1484 R-33): hasRetainedRevision checks retained entry OIDs without decoding pre-epoch basis trees.
    if (current === null) { throw new Error('expected published basis'); }
    await store.retainBasis(LANE, current);
    expect(await store.hasRetainedRevision(LANE, current.revision)).toBe(true);
    expect(await store.hasRetainedRevision(LANE, legacyBasisTree)).toBe(true);
    expect(await store.hasRetainedRevision(LANE, '0'.repeat(40))).toBe(false);
    expect(await store.hasRetainedRevision('other-lane', current.revision)).toBe(false);
    await expect(store.readRetainedBases(LANE)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });

    // BP-F-1 (R-34): Non-tree OID (blob) at cone/retained throws ConeRecordError(E_CONE_RECORD_CORRUPT), not CasError(TREE_PARSE_ERROR).
    const blobOid = await history.writeBlob('not-a-tree');
    await history.updateRef(`refs/warp/${LANE}/cone/retained`, blobOid);
    await expect(store.hasRetainedRevision(LANE, current.revision)).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: `Retained cone bases tree ${blobOid} is not a tree`,
    });

    // #1500: a non-tree object at a basis ref is corruption, not a raw git-cas TREE_PARSE_ERROR.
    await history.updateRef(HEAD, blobOid);
    const refusal = await store.readBasis(HEAD_OF_LANE).catch((error: Error) => error);
    expect(refusal).toBeInstanceOf(ConeRecordError);
    expect(refusal).toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: `Cone basis tree ${blobOid} is not a tree`, context: { tree: blobOid },
    });
  });
  it('refuses heads of an unknown layout or without a frontier, and surfaces ref failures', async () => {
    const { history, store } = await fixture();
    const failure = vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(locked());
    await expect(store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null)).rejects.toThrow(ConeStoreUnavailableError);
    failure.mockRestore();
    await history.updateRef(HEAD, await history.writeTree([]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { layout: '(unmarked)' } });
    const layoutTwo = await history.writeBlob('git-warp cone record trie\nlayout 2: 16-way route digits, buckets of 32 records\n');
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${layoutTwo}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
    const otherLayout = await history.writeBlob('git-warp cone record trie\nlayout 11\n');
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${otherLayout}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
    const layout = await history.writeBlob(CONE_TRIE_LAYOUT);
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${layout}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('refuses a layout-4 head, which has no selection shards (#816), so it is rebuilt from the writer chains', async () => {
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${published?.revision ?? ''}:frontier`] })).trim();
    const layoutFour = await history.writeBlob(
      'git-warp cone record trie\nlayout 4: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings\n',
    );
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${frontier}\tfrontier`, `100644 blob ${layoutFour}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
  });

  it('refuses a layout-5 head, which keeps adjacency pages instead of adjacency blocks (#816 S2), before v21.0.0', async () => {
    // No release wrote layout 5 (v20.0.0 has no cone store), so the M3 ruling allows the manual cone-ref deletion.
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${published?.revision ?? ''}:frontier`] })).trim();
    const layoutFive = await history.writeBlob('git-warp cone record trie\nlayout 5: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
      + 'ordinal liveness selection blocks of 1024 ordinals in chunks of 65536\n');
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${frontier}\tfrontier`, `100644 blob ${layoutFive}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
    expect(CONE_TRIE_LAYOUT).toContain('layout 11: ');
  });

  it('refuses a layout-6 head, which keeps rank-addressed directory pages instead of content-defined leaves (#1292), before v21.0.0', async () => {
    // No release wrote layout 6 (v20.0.0 has no cone store), so the M3 ruling allows the manual cone-ref deletion.
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${published?.revision ?? ''}:frontier`] })).trim();
    const layoutSix = await history.writeBlob('git-warp cone record trie\nlayout 6: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
      + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages\n');
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${frontier}\tfrontier`, `100644 blob ${layoutSix}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
    expect(CONE_TRIE_LAYOUT).toContain('radix-4 selection directories');
  });

  it.each([
    ['layout-9 head, which has no presence blocks (#1293),', LAYOUT_9_MARKER],
    ['layout-9 head with no admission line', LAYOUT_9_GEOMETRY],
    ['layout-10 head, which can lack overruled clears (#1678),', LAYOUT_10_MARKER],
    ['layout-10 head with no admission line', LAYOUT_10_GEOMETRY],
  ])('refuses a %s and reads no record', async (_name, marker) => {
    // No release wrote layout 9 or 10, so the M3 ruling allows the archive-first operator recovery.
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const kept = (await plumbing.execute({ args: ['ls-tree', published?.revision ?? ''] })).trim().split('\n').filter((entry) => !entry.endsWith('\tlayout'));
    const oldLayout = await history.writeBlob(marker);
    // The records entry names no object: a refusal that came after a read of the records would be another error.
    const absent = `040000 tree ${await history.writeTree([])}\trecords`;
    const head = await history.writeTree([...kept, `100644 blob ${oldLayout}\tlayout`, absent]);
    await history.updateRef(HEAD, head);
    const read = vi.spyOn(store, 'readRecords');
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { ref: HEAD, layout: marker } });
    expect(read).not.toHaveBeenCalled();
    expect((await plumbing.execute({ args: ['rev-parse', HEAD] })).trim()).toBe(head);
  });

  it('refuses an unreleased layout-7 head before it reads its records (#1347)', async () => {
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${published?.revision ?? ''}:frontier`] })).trim();
    const marker = 'git-warp cone record trie\nlayout 7: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
      + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
      + 'selection directories in content-defined leaves of 16 entries on average under a root\n';
    const layout = await history.writeBlob(marker);
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${frontier}\tfrontier`, `100644 blob ${layout}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({
      code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: LANE, ref: HEAD, layout: marker },
      message: expect.stringMatching(ARCHIVE_FIRST_GUIDANCE),
    });
  });

  it('refuses a layout-8 head, which has no edge posting lists (#1437), before it reads its records', async () => {
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${published?.revision ?? ''}:frontier`] })).trim();
    const marker = 'git-warp cone record trie\nlayout 8: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
      + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
      + 'radix-4 selection directories with buckets of at most 32 entries and ordered chunk traversal\n'
      + 'admission add-dot-ownership/1\n';
    const layout = await history.writeBlob(marker);
    await history.updateRef(HEAD, await history.writeTree([`100644 blob ${frontier}\tfrontier`, `100644 blob ${layout}\tlayout`]));
    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({
      code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: LANE, ref: HEAD, layout: marker },
      message: expect.stringMatching(ARCHIVE_FIRST_GUIDANCE),
    });
    expect(CONE_TRIE_LAYOUT).toContain('ordered radix-4 edge posting lists');
  });
});

describe('GitConeRecordStoreAdapter strand heads, retained bases and dropped heads (#1039)', () => {
  const RETAINED = `refs/warp/${LANE}/cone/retained`;

  async function retainedNames(plumbing: Plumbing): Promise<string[]> {
    return (await plumbing.execute({ args: ['ls-tree', '--name-only', `${RETAINED}:r`] })).trim().split('\n');
  }

  async function captured(store: GitConeRecordStoreAdapter, id: string): Promise<StoredConeBasis> {
    const root = await store.writeRecords(ConeRoot.empty(), [node(id)]);
    const stored = await store.publishBasis(
      ConeBasisHead.forStrandBase(LANE, id.padStart(64, '0')),
      new ConeBasis({ root, frontier: ConeFrontier.empty(), ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() }),
      null,
    );
    if (stored === null) { throw new Error('publication lost'); }
    return stored;
  }

  it('marks strand base and strand heads with the layout and names the head in a layout refusal', async () => {
    const { history, plumbing, store } = await fixture();
    const base = await captured(store, 'f1');
    expect(CONE_TRIE_LAYOUT.startsWith(await plumbing.execute({ args: ['cat-file', 'blob', `${base.revision}:layout`] }))).toBe(true);
    const strand = ConeBasisHead.forStrand(LANE, 'f'.repeat(64));
    await store.publishBasis(strand, base.basis, null);
    expect((await store.readBasis(strand))?.basis.equals(base.basis)).toBe(true);
    await history.updateRef(strand.ref(), await history.writeTree([]));
    await expect(store.readBasis(strand)).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: LANE, ref: strand.ref() } });
  });

  it('keeps each captured basis tree reachable once, with one fast-import per retention', async () => {
    const { plumbing, store } = await fixture();
    const first = await captured(store, 'a1');
    const streams = vi.spyOn(plumbing, 'executeStream');
    await store.retainBasis(LANE, first);
    const commands = streams.mock.calls.map((call) => call[0].args[0]);
    expect(commands.filter((command) => command === 'fast-import')).toHaveLength(1);
    expect(commands.filter((command) => command === 'mktree' || command === 'hash-object' || command === 'ls-tree')).toEqual([]);
    streams.mockRestore();
    await store.retainBasis(LANE, first);
    expect(await retainedNames(plumbing)).toEqual([`000000000001-${first.revision}`]);
    const second = await captured(store, 'a2');
    await store.retainBasis(LANE, second);
    expect((await retainedNames(plumbing)).map((name) => name.slice(13))).toEqual([first.revision, second.revision]);
    expect((await plumbing.execute({ args: ['cat-file', '-t', `${RETAINED}:r/000000000002-${second.revision}`] })).trim()).toBe('tree');
  });

  it('reads the retained bases back, oldest first, and none before any retention', async () => {
    const { store } = await fixture();
    expect(await store.readRetainedBases(LANE)).toEqual([]);
    const first = await captured(store, 'd1');
    const second = await captured(store, 'd2');
    await store.retainBasis(LANE, first);
    await store.retainBasis(LANE, second);
    const retained = await store.readRetainedBases(LANE);
    expect(retained.map((stored) => stored.revision)).toEqual([first.revision, second.revision]);
    expect(retained[1]?.basis.equals(second.basis)).toBe(true);
  });

  it('directs an unsupported retained basis to archive-first layout recovery', async () => {
    const { history, store } = await fixture();
    const otherLayout = new GitConeRecordStoreAdapter({
      history, codec: new CborCodec(), random: new SequenceRandomPort(), directory: new SelectionDirectoryLayout(2),
    });
    const basis = await otherLayout.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    if (basis === null) { throw new Error('publication lost'); }
    await otherLayout.retainBasis(LANE, basis);

    await expect(store.readRetainedBases(LANE)).rejects.toMatchObject({
      code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: LANE, ref: RETAINED, layout: otherLayout.recordLayout() },
      message: expect.stringMatching(ARCHIVE_FIRST_GUIDANCE),
    });
  });

  it('bounds the retained bases to the most recent captures', async () => {
    const { plumbing, store } = await fixture();
    const stored: StoredConeBasis[] = [];
    for (let index = 0; index <= CONE_RETAINED_BASES; index += 1) {
      const basis = await captured(store, `b${index}`);
      stored.push(basis);
      await store.retainBasis(LANE, basis);
    }
    const names = await retainedNames(plumbing);
    expect(names).toHaveLength(CONE_RETAINED_BASES);
    expect(names[0]?.endsWith(stored[1]?.revision ?? '')).toBe(true);
    expect(names.some((name) => name.endsWith(stored[0]?.revision ?? ''))).toBe(false);
  }, 60_000);

  it('retries a lost retention race, reports persistent contention and surfaces other ref failures', async () => {
    const { history, plumbing, store } = await fixture();
    const first = await captured(store, 'c1');
    const swap = vi.spyOn(history, 'compareAndSwapRef');
    swap.mockImplementationOnce(async (ref, oid) => { await history.updateRef(ref, oid); throw new Error('lost race'); });
    await store.retainBasis(LANE, first);
    expect(swap).toHaveBeenCalledTimes(1);
    expect(await retainedNames(plumbing)).toEqual([`000000000001-${first.revision}`]);

    const second = await captured(store, 'c2');
    let rival = 100;
    swap.mockImplementation(async (ref) => {
      rival += 1;
      const directory = await history.writeTree([`040000 tree ${first.revision}\t000000000${rival}-${first.revision}`]);
      await history.updateRef(ref, await history.writeTree([`040000 tree ${directory}\tr`]));
      throw new Error('lost race');
    });
    await expect(store.retainBasis(LANE, second)).rejects.toMatchObject({ code: 'E_CONE_RETAIN_CONTENDED' });

    swap.mockRestore();
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(new Error('disk full'));
    await expect(store.retainBasis(LANE, second)).rejects.toThrow('disk full');
  });

  it('refuses a malformed retained tree or entry', async () => {
    const { history, store } = await fixture();
    const basis = await captured(store, 'd1');
    const refuse = async (top: string[]): Promise<void> => {
      await history.updateRef(RETAINED, await history.writeTree(top));
      await expect(store.retainBasis(LANE, basis)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    };
    const directory = async (entries: string[]): Promise<string> => await history.writeTree(entries);
    await refuse([`040000 tree ${await directory([`040000 tree ${basis.revision}\tnot-a-sequence`])}\tr`]);
    const blob = await history.writeBlob('stray');
    await refuse([`040000 tree ${await directory([`100644 blob ${blob}\t000000000001-${blob}`])}\tr`]);
    await refuse([`100644 blob ${blob}\tr`]);
    await refuse([`040000 tree ${basis.revision}\tx`]);
    await refuse([]);
  });

  it('drops a published head and ignores an absent one', async () => {
    const { history, store } = await fixture();
    const head = ConeBasisHead.forStrand(LANE, 'e'.repeat(64));
    await store.dropBasis(head);
    await store.publishBasis(head, ConeBasis.empty(), null);
    expect(await history.readRef(head.ref())).not.toBeNull();
    await store.dropBasis(head);
    expect(await history.readRef(head.ref())).toBeNull();
    expect(await store.readBasis(head)).toBeNull();
  });
});

describe('GitConeRecordStoreAdapter host failures (#1079)', () => {
  async function unavailability(read: Promise<object | null>, failure: Error): Promise<void> {
    const rejected = await read.then(() => null, (error: Error) => error);
    expect(rejected).toBeInstanceOf(ConeStoreUnavailableError);
    expect(rejected).toMatchObject({ code: 'E_CONE_STORE_UNAVAILABLE', cause: failure });
  }

  it('reports a held lock beneath a record or basis read as an unavailable store, keeping its cause', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const blob = locked();
    vi.spyOn(history, 'readBlob').mockRejectedValueOnce(blob);
    await unavailability(store.readRecords(root, [ConeRecordKey.forNode('a')]), blob);
    const ref = locked();
    vi.spyOn(history, 'readRef').mockRejectedValueOnce(ref);
    await unavailability(store.readBasis(HEAD_OF_LANE), ref);
  });

  it('reports a ref that cannot be locked or read for permission as an unavailable store', async () => {
    const { history, store } = await fixture();
    const locked = new PersistenceError('Ref I/O error: cone head', PersistenceError.E_REF_IO);
    vi.spyOn(history, 'readRef').mockRejectedValueOnce(locked);
    await unavailability(store.readBasis(HEAD_OF_LANE), locked);
  });

  it('reports a host failure deleting a basis head as an unavailable store', async () => {
    const { history, store } = await fixture();
    await store.publishBasis(HEAD_OF_LANE, ConeBasis.empty(), null);
    const busy = locked();
    vi.spyOn(history, 'deleteRef').mockRejectedValueOnce(busy);
    await unavailability(store.dropBasis(HEAD_OF_LANE).then(() => null), busy);
  });

  it('refuses a stored record that does not decode as corruption, keeping defects as they are', async () => {
    const { history, store } = await fixture();
    const garbage = await history.writeBlob('not a cbor cone record');
    const family = await history.writeTree([`100644 blob ${garbage}\t${ConeRecordKey.forNode('b').route}`]);
    const forged = ConeRoot.at(await history.writeTree([`040000 tree ${family}\tn`]));
    await expect(store.readRecords(forged, [ConeRecordKey.forNode('b')])).rejects.toMatchObject({ name: 'ConeRecordError', code: 'E_CONE_RECORD_CORRUPT' });
    const defect = new TypeError('a decoder defect');
    // Cone records decode under the bound the write check uses (#1292 F-15), through `decodeWithin`.
    vi.spyOn(CborCodec.prototype, 'decodeWithin').mockImplementationOnce(() => { throw defect; });
    await expect(store.readRecords(forged, [ConeRecordKey.forNode('b')])).rejects.toBe(defect);
  });

  it('keeps the refusal of the codec as the cause of the corruption, on a read by key and on a walk', async () => {
    const { history, store } = await fixture();
    const truncated = await history.writeBlob(new CborCodec().encode({ kind: 'node', id: 'b' }).slice(0, -1));
    const family = await history.writeTree([`100644 blob ${truncated}\t${ConeRecordKey.forNode('b').route}`]);
    const root = ConeRoot.at(await history.writeTree([`040000 tree ${family}\tn`]));
    const corrupt = { name: 'ConeRecordError', code: 'E_CONE_RECORD_CORRUPT', cause: expect.any(MessageCodecError) };

    await expect(store.readRecords(root, [ConeRecordKey.forNode('b')])).rejects.toMatchObject({ ...corrupt, context: { key: ConeRecordKey.forNode('b').toString() } });
    await expect(store.walkFamily(root, 'node', () => true).next()).rejects.toMatchObject({ ...corrupt, context: { oid: truncated } });
  });

  it('refuses a stored record that its own class refuses as corruption, on a read by key and on a walk', async () => {
    const { history, store } = await fixture();
    const nameless = await history.writeBlob(new CborCodec().encode({ kind: 'node', id: '', adds: [], tombs: [], birth: null, clear: null, props: [] }));
    const family = await history.writeTree([`100644 blob ${nameless}\t${ConeRecordKey.forNode('b').route}`]);
    const root = ConeRoot.at(await history.writeTree([`040000 tree ${family}\tn`]));
    const corrupt = { name: 'ConeRecordError', code: 'E_CONE_RECORD_CORRUPT', cause: { code: 'E_CONE_RECORD_INVALID' } };

    await expect(store.readRecords(root, [ConeRecordKey.forNode('b')])).rejects.toMatchObject({ ...corrupt, context: { key: ConeRecordKey.forNode('b').toString() } });
    await expect(store.walkFamily(root, 'node', () => true).next()).rejects.toMatchObject({ ...corrupt, context: { oid: nameless } });
  });

  it('reports a held lock beneath a write as unavailable, and rejects a Git process failure it cannot identify', async () => {
    const { history, store } = await fixture();
    const held = locked();
    const execute = vi.spyOn(history.plumbing, 'execute').mockRejectedValueOnce(held);
    await unavailability(store.writeRecords(ConeRoot.empty(), [node('a')]), held);
    const spawn = new GitPlumbingError('spawn git EAGAIN', 'ExecutionOrchestrator.orchestrate', {
      originalError: Object.assign(new Error('spawn git EAGAIN'), { code: 'EAGAIN' }),
    });
    execute.mockRejectedValueOnce(spawn);
    await expect(store.writeRecords(ConeRoot.empty(), [node('a')])).rejects.toBe(spawn);
  });

  it('passes typed failures and defects through unchanged, and refuses a thrown non-error as a defect', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('a')]);
    const missing = new PersistenceError('object missing', PersistenceError.E_MISSING_OBJECT);
    const reads = vi.spyOn(history, 'readTreeObjectEntries').mockRejectedValueOnce(missing);
    await expect(store.readRecords(root, [ConeRecordKey.forNode('a')])).rejects.toBe(missing);
    const defect = new RangeError('a defect');
    reads.mockRejectedValueOnce(defect);
    await expect(store.readRecords(root, [ConeRecordKey.forNode('a')])).rejects.toBe(defect);
    reads.mockImplementationOnce(() => { throw 'not an error'; });
    await expect(store.readRecords(root, [ConeRecordKey.forNode('a')])).rejects.toMatchObject({ code: 'E_CONE_STORE_HOST_DEFECT' });
  });
});

describe('GitConeRecordStoreAdapter and a concurrent git gc (#1127)', () => {
  const RETAINED = `refs/warp/${LANE}/cone/retained`;
  const FRONTIER = ConeFrontier.empty().advanced('w1', new ConeWriterPosition('a'.repeat(40), 1));

  /** Removes every unreachable object, however young: what `git gc --prune=now` does while a write runs. */
  function pruneNow(directory: string): void {
    execFileSync('git', ['gc', '--prune=now', '--quiet'], { cwd: directory });
  }

  it('reports a captured records tree pruned before its inventory pin is created', async () => {
    const { directory, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('pruned')]);
    pruneNow(directory);
    await expect(store.pinReadRoot(root)).rejects.toMatchObject({
      code: 'E_CONE_STORE_UNAVAILABLE',
      cause: { code: PersistenceError.E_MISSING_OBJECT, context: { oid: root.revision() } },
    });
  });

  it('preserves the original pin failure when its records tree still exists', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('present')]);
    const defect = new TypeError('pin transaction rejected');
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(defect);
    await expect(store.pinReadRoot(root)).rejects.toBe(defect);
  });

  it('refuses to pin a records tree that Git finds damaged as a corrupt record', async () => {
    const { history, store } = await fixture();
    const root = await store.writeRecords(ConeRoot.empty(), [node('damaged')]);
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(new GitPlumbingError('Git command failed with code 128', 'ExecutionOrchestrator.orchestrate', {
      code: 128, stderr: `error: unable to unpack ${root.revision()} header\nfatal: loose object ${root.revision()} (stored in .git/objects/x) is corrupt`,
    }));
    await expect(store.pinReadRoot(root)).rejects.toMatchObject({ name: 'ConeRecordError', code: 'E_CONE_RECORD_CORRUPT', context: { root: root.revision() } });
  });

  it('reports a basis tree that Git removed before the head named it as an unavailable store, and writes it again next time', async () => {
    const { directory, history, store } = await fixture();
    const compareAndSwapRef = history.compareAndSwapRef.bind(history);
    vi.spyOn(history, 'compareAndSwapRef').mockImplementationOnce(async (ref, oid, expected) => {
      pruneNow(directory);
      await compareAndSwapRef(ref, oid, expected);
    });
    const basis = new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() });

    await expect(store.publishBasis(HEAD_OF_LANE, basis, null)).rejects.toMatchObject({
      code: 'E_CONE_STORE_UNAVAILABLE', cause: { code: PersistenceError.E_MISSING_OBJECT, context: { ref: HEAD } },
    });
    expect(await history.readRef(HEAD)).toBeNull();

    const published = await store.publishBasis(HEAD_OF_LANE, basis, null);
    expect(published?.revision).toBe(await history.readRef(HEAD));
    expect((await store.readBasis(HEAD_OF_LANE))?.basis.equals(basis)).toBe(true);
  });

  it('reports a retained-bases tree that Git removed before the retained ref named it as an unavailable store', async () => {
    const { directory, history, store } = await fixture();
    const stored = await store.publishBasis(
      HEAD_OF_LANE, new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() }), null,
    );
    if (stored === null) { throw new Error('publication lost'); }
    const compareAndSwapRef = history.compareAndSwapRef.bind(history);
    vi.spyOn(history, 'compareAndSwapRef').mockImplementationOnce(async (ref, oid, expected) => {
      pruneNow(directory);
      await compareAndSwapRef(ref, oid, expected);
    });

    await expect(store.retainBasis(LANE, stored)).rejects.toMatchObject({
      code: 'E_CONE_STORE_UNAVAILABLE', cause: { code: PersistenceError.E_MISSING_OBJECT, context: { ref: RETAINED } },
    });
    expect(await history.readRef(RETAINED)).toBeNull();
  });

  // Only exit 1 with no diagnostic proves an object absent (`git cat-file -e`); any other probe failure proves nothing.
  it.each([
    ['exits 128', { code: 128, stderr: 'error: unable to unpack header of an object' }],
    ['exits 1 with a diagnostic', { code: 1, stderr: 'error: inflate: data stream error (incorrect header check)' }],
  ])('rejects with the ref failure itself when the existence probe %s', async (_case, details) => {
    const { history, store } = await fixture();
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(new Error('disk full'));
    const execute = history.plumbing.execute.bind(history.plumbing);
    const probeFailure = new GitPlumbingError(`Git command failed with code ${details.code}`, 'ExecutionOrchestrator.orchestrate', details);
    vi.spyOn(history.plumbing, 'execute').mockImplementation(async (options) => {
      if (options.args[0] === 'cat-file') {
        throw probeFailure;
      }
      return await execute(options);
    });

    await expect(store.publishBasis(
      HEAD_OF_LANE, new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() }), null,
    )).rejects.toThrow('disk full');
  });
});

describe('GitConeRecordStoreAdapter decode bound on write (#1347)', () => {
  const [address] = directoryRoots({ index: LIVENESS_INDEX, set: 'node' });
  const bucket = new SelectionDirectoryBucket(address, [entryOfChunk(chunkOf('writer'))]);

  it('admits a valid bounded directory record, and reports a generated blob past the reader bound', async () => {
    const { store } = await fixture();
    expect(store.recordOverBound(bucket)).toBeNull();
    const root = await store.writeRecords(ConeRoot.empty(), [bucket]);
    expect((await store.readRecords(root, [bucket.key()])).records()).toHaveLength(1);

    const codec = new CborCodec();
    const { store: guarded } = await fixture(codec);
    vi.spyOn(codec, 'encode').mockReturnValueOnce(new Uint8Array(MAX_CBOR_DECODE_BYTES + 1));
    const over = guarded.recordOverBound(bucket);
    expect(over?.key.equals(bucket.key())).toBe(true);
    expect(over?.reason).toContain('encoded byte length');
    expect(over?.encodedBytes).toBe(MAX_CBOR_DECODE_BYTES + 1);
  });
});
