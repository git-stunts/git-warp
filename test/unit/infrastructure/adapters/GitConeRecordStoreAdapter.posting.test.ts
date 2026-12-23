import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import EdgePostingAddress from '../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingEntry from '../../../../src/domain/retained/EdgePostingEntry.ts';
import EdgePostingList from '../../../../src/domain/retained/EdgePostingList.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../src/domain/services/cone/ConeBasisHead.ts';
import { readPostingNode, requirePostingNode } from '../../../../src/domain/services/cone/ConeEdgePostingNodes.ts';
import ConeLaneBasis from '../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import { compareStrings } from '../../../../src/domain/utils/StringComparison.ts';
import GitConeRecordStoreAdapter, { CONE_TRIE_LAYOUT } from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec, MAX_CBOR_DECODE_BYTES } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import MemoryConeFeed from '../../../helpers/MemoryConeFeed.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);
const LAYOUT = SelectionDirectoryLayout.CURRENT;
const OUT_HUB_LINKS = new EdgePostingList({ direction: 'out', subject: 'hub', label: 'links' });
const OUT_HUB = new EdgePostingList({ direction: 'out', subject: 'hub', label: null });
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

async function fixture(): Promise<{ plumbing: Plumbing; history: GitTimelineHistoryAdapter; store: GitConeRecordStoreAdapter }> {
  const directory = await mkdtemp(join(tmpdir(), 'cone-posting-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  histories.push(history);
  return { plumbing, history, store: new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() }) };
}

async function advance(lane: ConeLaneBasis): Promise<ConeBasis> {
  const basis = await lane.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('the lane did not fold');
  }
  return basis;
}

/** The edges of one list in walk order, read from Git one record at a time. */
async function walk(store: GitConeRecordStoreAdapter, root: ConeRoot, list: EdgePostingList): Promise<{ edges: string[]; records: number; forks: number }> {
  const walked: { edges: string[]; records: number; forks: number } = { edges: [], records: 0, forks: 0 };
  const open = async (address: EdgePostingAddress, expected: { entries: number; live: number } | null): Promise<void> => {
    const snapshot = await store.readRecords(root, [address.key()]);
    const node = expected === null ? readPostingNode(snapshot, address) : requirePostingNode(snapshot, address, expected);
    if (node === null) {
      return;
    }
    walked.records += 1;
    if (node instanceof EdgePostingBucket) {
      walked.edges.push(...node.entries.map((listed) => `${listed.edgeKey.replaceAll('\0', '>')}:${listed.live ? 'live' : 'dead'}`));
      return;
    }
    walked.forks += 1;
    for (const digit of node.digits()) {
      await open(node.fork.child(digit), { entries: node.entriesAt(digit), live: node.liveAt(digit) });
    }
  };
  await open(EdgePostingAddress.root(list, LAYOUT), null);
  return walked;
}

async function blobBytes(plumbing: Plumbing, root: ConeRoot, blobPaths: readonly string[]): Promise<number> {
  let bytes = 0;
  for (const path of blobPaths) {
    bytes += Number((await plumbing.execute({ args: ['cat-file', '-s', `${root.revision()}:${path}`] })).trim());
  }
  return bytes;
}

const paths = async (plumbing: Plumbing, root: ConeRoot): Promise<string[]> =>
  (await plumbing.execute({ args: ['ls-tree', '-r', '--name-only', root.revision()] })).trim().split('\n');

describe('GitConeRecordStoreAdapter edge posting records (#1437)', () => {
  it('stores posting records in their own family directory and reads them back', async () => {
    const { plumbing, store } = await fixture();
    const address = EdgePostingAddress.root(OUT_HUB_LINKS, LAYOUT);
    const bucket = new EdgePostingBucket(address, [
      new EdgePostingEntry({ edgeKey: encodeEdgeKey('hub', 'a', 'links'), live: true }),
      new EdgePostingEntry({ edgeKey: encodeEdgeKey('hub', 'b', 'links'), live: false }),
    ]);
    const branch = new EdgePostingBranch({ address: EdgePostingAddress.root(OUT_HUB, LAYOUT), prefix: '01', entries: [1, 0, 40, 0], live: [0, 0, 40, 0] });

    expect(store.recordOverBound(bucket)).toBeNull();
    const root = await store.writeRecords(ConeRoot.empty(), [bucket, branch]);

    expect(await paths(plumbing, root)).toEqual([`p/${bucket.key().route}`, `p/${branch.key().route}`].sort(compareStrings));
    const snapshot = await store.readRecords(root, [bucket.key(), branch.key()]);
    const readBucket = readPostingNode(snapshot, address);
    const readBranch = readPostingNode(snapshot, branch.address);
    expect(readBucket instanceof EdgePostingBucket && readBucket.equals(bucket)).toBe(true);
    expect(readBranch instanceof EdgePostingBranch ? [readBranch.fork.path, readBranch.entries, readBranch.live] : null).toEqual(['01', [1, 0, 40, 0], [0, 0, 40, 0]]);
  });

  it('refuses a stored posting record that does not decode, and a posting blob stored under another list', async () => {
    const { history, store } = await fixture();
    const address = EdgePostingAddress.root(OUT_HUB_LINKS, LAYOUT);
    const other = EdgePostingAddress.root(OUT_HUB, LAYOUT);
    const codec = new CborCodec();
    const damaged = codec.encode({ kind: 'edge-posting-bucket', address: ['out', 'hub', 'links', 32, [0, new Uint8Array()]], edges: [['b', true], ['a', true]] });
    const valid = codec.encode({ kind: 'edge-posting-bucket', address: ['out', 'hub', 'links', 32, [0, new Uint8Array()]], edges: [['a', true]] });
    const rootOf = async (bytes: Uint8Array, route: string): Promise<ConeRoot> => {
      const family = await history.writeTree([`100644 blob ${await history.writeBlob(bytes)}\t${route}`]);
      return ConeRoot.at(await history.writeTree([`040000 tree ${family}\tp`]));
    };

    await expect(store.readRecords(await rootOf(damaged, address.key().route), [address.key()])).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    await expect(store.readRecords(await rootOf(valid, other.key().route), [other.key()])).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('folds a lane into Git posting lists, keeps a full bucket far below the decode bound, and reads them through a second adapter', async () => {
    const { plumbing, history, store } = await fixture();
    const feed = new MemoryConeFeed(LANE);
    const spokes = Array.from({ length: 100 }, (_unused, position) => `spoke-${String(position).padStart(3, '0')}`);
    feed.append('w1', [new NodeAdd('hub', new Dot('w1', 1)), ...spokes.map((spoke, position) => new EdgeAdd({
      from: 'hub', to: spoke, label: position % 4 === 0 ? 'tags' : 'links', dot: new Dot('w1', position + 2),
    }))]);
    feed.append('w2', [new EdgeRemove({ from: 'hub', to: 'spoke-001', label: 'links', observedDots: [Dot.encode(new Dot('w1', 3))] })]);
    const basis = await advance(ConeLaneBasis.ofLane({ store, feed, lane: LANE }));

    const expected = (label: string | null): string[] => spokes
      .map((spoke, position) => ({ spoke, label: position % 4 === 0 ? 'tags' : 'links' }))
      .filter((edge) => label === null || edge.label === label)
      .map((edge) => `hub>${edge.spoke}>${edge.label}:${edge.spoke === 'spoke-001' ? 'dead' : 'live'}`).sort(compareStrings);
    const reopened = new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() });
    const stored = await reopened.readBasis(HEAD);
    expect(stored?.basis.root.revision()).toBe(basis.root.revision());
    expect((await plumbing.execute({ args: ['cat-file', 'blob', `${HEAD.ref()}:layout`] }))).toContain(CONE_TRIE_LAYOUT.trimEnd());
    const every = await walk(reopened, basis.root, OUT_HUB);
    const links = await walk(reopened, basis.root, OUT_HUB_LINKS);
    expect(every.edges).toEqual(expected(null));
    expect(links.edges).toEqual(expected('links'));
    expect((await walk(reopened, basis.root, new EdgePostingList({ direction: 'in', subject: 'spoke-001', label: null }))).edges).toEqual(['hub>spoke-001>links:dead']);
    expect(every.forks).toBeGreaterThan(0);

    // 100 edges give 100 edge records, and 4 lists per edge: 2 hub lists and 200 one-entry lists at the spokes.
    const storedPaths = await paths(plumbing, basis.root);
    const postings = storedPaths.filter((path) => path.startsWith('p/'));
    expect(postings).toHaveLength(every.records + links.records + (await walk(reopened, basis.root, new EdgePostingList({ direction: 'out', subject: 'hub', label: 'tags' }))).records + 200);
    const sizes: number[] = [];
    for (const path of postings) {
      sizes.push(Number((await plumbing.execute({ args: ['cat-file', '-s', `${basis.root.revision()}:${path}`] })).trim()));
    }
    expect(Math.max(...sizes)).toBeLessThan(MAX_CBOR_DECODE_BYTES / 1_000);

    // Real-Git storage of the lists against the edge records they index (#1437 acceptance 6).
    const edgeBytes = await blobBytes(plumbing, basis.root, storedPaths.filter((path) => path.startsWith('e/')));
    const postingBytes = sizes.reduce((sum, size) => sum + size, 0);
    console.log('EDGE_POSTING_GIT_COST', JSON.stringify({
      edges: spokes.length, edgeRecords: storedPaths.filter((path) => path.startsWith('e/')).length, edgeBytes,
      postingRecords: postings.length, postingBytes, postingBytesPerEdge: Math.round(postingBytes / spokes.length),
      hubListRecords: every.records + links.records, largestPostingBlob: Math.max(...sizes),
    }));
    // Four entries per edge, each smaller than the edge record: the lists stay below four times the edge records.
    expect(postingBytes).toBeLessThan(4 * edgeBytes);
  });

  it('refuses a layout-8 head, and folds the lane again with its posting lists once the head is gone', async () => {
    const { plumbing, history, store } = await fixture();
    const feed = new MemoryConeFeed(LANE);
    feed.append('w1', [new EdgeAdd({ from: 'hub', to: 'a', label: 'links', dot: new Dot('w1', 1) })]);
    const lane = ConeLaneBasis.ofLane({ store, feed, lane: LANE });
    const current = await advance(lane);
    const entries = (await plumbing.execute({ args: ['ls-tree', HEAD.ref()] })).trim().split('\n').filter((entry) => !entry.endsWith('\tlayout') && !entry.endsWith('\trecords'));
    const layoutEight = await history.writeBlob(CONE_TRIE_LAYOUT.replace('layout 9: ', 'layout 8: ').replace(/; ordered radix-4 edge posting lists[^\n]*/u, ''));
    // A layout-8 records tree is the same tree without the `p` directory.
    const families = (await plumbing.execute({ args: ['ls-tree', current.root.revision()] })).trim().split('\n').filter((entry) => !entry.endsWith('\tp'));
    const records = await history.writeTree(families);
    await history.updateRef(HEAD.ref(), await history.writeTree([...entries, `100644 blob ${layoutEight}\tlayout`, `040000 tree ${records}\trecords`]));

    const restarted = ConeLaneBasis.ofLane({ store: new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() }), feed, lane: LANE });
    await expect(restarted.advance()).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { ref: HEAD.ref() } });
    await history.deleteRef(HEAD.ref());
    const rebuilt = await advance(restarted);

    expect(rebuilt.root.revision()).toBe(current.root.revision());
    expect((await walk(store, rebuilt.root, OUT_HUB_LINKS)).edges).toEqual(['hub>a>links:live']);
  });
});
